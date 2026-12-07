import { randomBytes, randomUUID } from 'node:crypto'
import Stripe from 'stripe'
import { expect, it } from 'vitest'

import { teamInvoiceTestStorage } from './accepted-team-invoice.test-fixture'
import {
	confirmTeamInvoice,
	recoverTeamInvoice,
	startTeamInvoice,
	type TeamInvoiceDeps,
} from './create-team-invoice'
import type { TeamInvoiceResult } from './schema'
import { createAndSendTeamInvoice } from './stripe-team-invoice'
import { appBulkPriceSource } from './team-price-source'

const key = process.env.AIH_STRIPE_SANDBOX_KEY ?? ''
const YEAR_END_TEAM_SALE_CLOSE = Date.parse('2026-12-22T08:00:00Z')

// Commerce-rig sandbox receipt: real Stripe writes on a synthetic catalog;
// in-memory verification/order storage and intercepted confirmation mail.
// Nothing needs a database, webhook, real inbox, or Vercel preview.
it.skipIf(!key)(
	'sends a real $149-per-seat test invoice after the simulated close',
	async () => {
		if (!/^(sk|rk)_test_/.test(key))
			throw new Error('The invoice proof requires a Stripe test key')
		const stripe = new Stripe(key, {
			apiVersion: '2024-06-20' as Stripe.LatestApiVersion,
		})
		const metadata = {
			rig: 'aihero-commerce',
			rig_run: `team-invoice-lock-${randomUUID()}`,
		}
		const stripeProduct = await stripe.products.create({
			name: 'Crash Course invoice lock test',
			metadata,
		})
		let stripePriceId: string | undefined
		let invoiceId: string | undefined
		try {
			const stripePrice = await stripe.prices.create({
				product: stripeProduct.id,
				currency: 'usd',
				unit_amount: 29_900,
				tax_behavior: 'exclusive',
				metadata,
			})
			stripePriceId = stripePrice.id
			const productId = 'product-ma254'
			const billingEmail = `billing-${randomUUID()}@example.test`
			let at = YEAR_END_TEAM_SALE_CLOSE - 1
			const now = () => new Date(at)
			const storage = teamInvoiceTestStorage(now)
			const messages: string[] = []
			const results = new Map<string, TeamInvoiceResult>()
			const priceSource = appBulkPriceSource({
				defaultSaleCoupon: async () =>
					at < YEAR_END_TEAM_SALE_CLOSE
						? {
								merchantCouponId: 'rig-fixed-sale',
								couponId: 'rig-app-sale',
								expires: new Date(YEAR_END_TEAM_SALE_CLOSE),
								stripeCouponId: 'never-used',
								amountDiscount: 15_000,
							}
						: null,
				formatPrice: async ({ quantity }) => ({
					quantity,
					unitPrice: 299,
					fullPrice: 299 * quantity,
					calculatedPrice: 299 * quantity,
				}),
				stripeCouponIdFor: async () => null,
			})
			const deps: TeamInvoiceDeps = {
				now,
				...storage,
				rateLimit: async () => true,
				dailyCeiling: async () => true,
				newToken: () => randomBytes(32).toString('base64url'),
				sendConfirmation: async ({ to, token }) => {
					expect(to).toBe(billingEmail)
					messages.push(token)
				},
				idempotency: {
					get: async (orderKey) => results.get(orderKey) ?? null,
					lock: async () => true,
					unlock: async () => undefined,
					set: async (orderKey, result) => void results.set(orderKey, result),
				},
				loadProduct: async () => ({
					product: {
						id: productId,
						name: 'AI Coding Crash Course',
						type: 'self-paced',
						status: 1,
						fields: { state: 'published', visibility: 'public' },
					},
					purchaseCount: 0,
					heldSeats: 0,
					stripePriceId: stripePrice.id,
					stripeProductId: stripeProduct.id,
					listUnitAmount: 29_900,
					stripeTaxBehavior: stripePrice.tax_behavior ?? undefined,
				}),
				buyer: async () => {
					throw new Error('A locked order must not look up a buyer')
				},
				priceSource: () => priceSource,
				invoicingEnabled: () => true,
				createInvoice: async (input) => {
					const invoice = await createAndSendTeamInvoice(stripe, input)
					invoiceId = invoice.invoiceId
					return invoice
				},
				forwardRequest: async () => {
					throw new Error('Unexpected support request')
				},
				log: () => undefined,
				extraMetadata: metadata,
			}
			const context = { ip: '203.0.113.10' }
			expect(
				(
					await startTeamInvoice(
						{
							productId,
							billingEmail,
							companyName: 'Invoice Lock Test Co',
							seats: 5,
							timestamp: new Date(at - 10_000).toISOString(),
						},
						context,
						deps,
					)
				).kind,
			).toBe('confirm-sent')
			const first = messages[0]!
			const archived = await stripe.prices.update(stripePrice.id, { active: false })
			expect(archived.active).toBe(false)
			const probe = await stripe.customers.create({ metadata })
			try {
				await expect(stripe.invoiceItems.create({ customer: probe.id, price: archived.id })).rejects.toThrow(/inactive|active/i)
			} finally {
				await stripe.customers.del(probe.id)
			}
			at = YEAR_END_TEAM_SALE_CLOSE + 60 * 60 * 1000
			expect((await confirmTeamInvoice(first, deps)).kind).toBe('expired')
			await recoverTeamInvoice(first, context, deps)
			const second = messages[1]!
			expect(second).toBeTruthy()
			expect((await confirmTeamInvoice(second, deps)).kind).toBe('sent')
			if (!invoiceId) throw new Error('Stripe did not return an invoice ID')
			const invoice = await stripe.invoices.retrieve(invoiceId)
			expect(invoice).toMatchObject({
				livemode: false,
				status: 'open',
				currency: 'usd',
				subtotal: 149_500,
				total: 74_500,
				metadata: {
					...metadata,
					productId,
					policy: 'app-sale:fixed',
					seats: '5',
				},
				lines: { data: [{ quantity: 5, price: { tax_behavior: 'exclusive' } }] },
				total_discount_amounts: [{ amount: 75_000 }],
			})
			console.info('Sandbox locked team invoice proof', {
				id: invoice.id,
				status: invoice.status,
				currency: invoice.currency,
				totalCents: invoice.total,
				seats: invoice.lines.data[0]?.quantity,
				sandboxRun: metadata.rig_run,
			})
		} finally {
			if (invoiceId) await stripe.invoices.voidInvoice(invoiceId)
			if (stripePriceId)
				await stripe.prices.update(stripePriceId, { active: false })
			await stripe.products.update(stripeProduct.id, { active: false })
		}
	},
	60_000,
)
