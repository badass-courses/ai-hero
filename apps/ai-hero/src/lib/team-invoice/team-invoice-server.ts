import 'server-only'

import { randomBytes } from 'node:crypto'

import { pricingFactsSourceLayer } from '@/app/api/front-desk/pricing-facts-source'
import {
	existingSeatsFact,
	PricingFactsSource,
} from '@/app/api/front-desk/pricing-facts'
import { hooks as frontDeskHooks } from '@/app/api/front-desk/hooks'
import { stripeProvider } from '@/coursebuilder/stripe-provider'
import { courseBuilderAdapter } from '@/db'
import BasicEmail from '@/emails/basic-email'
import { env } from '@/env.mjs'
import { c5DecisionCutover } from '@/lib/c5-pricing/config'
import { frontDeskData } from '@/lib/c5-pricing/server'
import { c5PricingClosed } from '@/lib/c5-pricing/switch-server'
import { readCapacityPurchaseCount } from '@/lib/purchase-count'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'
import { sendAnEmail } from '@/coursebuilder/send-email'
import { Ratelimit } from '@upstash/ratelimit'
import { Effect } from 'effect'

import { price as enginePrice } from '@ai-hero/front-desk-support/pricing'

import type { StripePaymentAdapter } from '@coursebuilder/commerce/stripe-provider'

import { appTeamPriceSource } from './app-team-price-source'
import {
	SELF_SERVE_TEAM_INVOICE_SOURCE,
	type TeamInvoiceDeps,
	type TeamInvoiceProduct,
} from './create-team-invoice'
import { loadTeamInvoiceProduct } from './load-product'
import { loadTeamQuoteProduct } from './load-quote-product'
import { teamInvoiceRedisStorage } from './team-invoice-redis'
import { teamIpLimits } from './team-ip-limits'
import type { TeamQuoteDeps } from './team-quote'
import { createAndSendTeamInvoice } from './stripe-team-invoice'
import type { OpenTeamInvoice } from './team-invoice-expiry'
import {
	enginePriceSource,
	teamInvoicingEnabled,
	teamPriceSourceFor,
	type TeamPriceSource,
} from './team-price-source'

const stripe = () =>
	(stripeProvider.options.paymentsAdapter as StripePaymentAdapter).stripe

/** The engine prices C5 only when front-desk's URL and pricing token are set. */
export const frontDeskPricingConfigured = () =>
	Boolean(env.FRONT_DESK_URL && env.FRONT_DESK_PRICING_TOKEN)

/** Whether the page should offer "Pay by invoice" for this product. */
export const isTeamInvoicingEnabled = (productId: string) =>
	teamInvoicingEnabled(productId, frontDeskPricingConfigured())

const appBulk = appTeamPriceSource(courseBuilderAdapter)

const engine = (): TeamPriceSource | null => {
	const data = frontDeskData()
	return data
		? enginePriceSource({
				policy: (productId) => data.policy(productId),
				quotes: (input) => data.bindingQuotes(input),
				price: enginePrice,
				now: () => new Date(),
				disabled: c5PricingClosed,
			})
		: null
}

const OPEN_SELF_SERVE_QUERY = `status:'open' AND metadata['source']:'${SELF_SERVE_TEAM_INVOICE_SOURCE}' AND metadata['app']:'ai-hero'`

/**
 * Open self-serve team invoices, from Stripe's search. Search lags writes by
 * about a minute, so a hold can be that late; the expiry job is the backstop.
 */
export async function openTeamInvoices(
	productId?: string,
): Promise<OpenTeamInvoice[]> {
	const query = productId
		? `${OPEN_SELF_SERVE_QUERY} AND metadata['productId']:'${productId.replace(/[^\w-]/g, '')}'`
		: OPEN_SELF_SERVE_QUERY
	const invoices = await stripe()
		.invoices.search({ query, limit: 100 })
		.autoPagingToArray({ limit: 500 })
	return invoices.flatMap((invoice) => {
		const seats = Number(invoice.metadata?.seats)
		const id = invoice.metadata?.productId
		return id && Number.isInteger(seats) && seats > 0
			? [{ id: invoice.id, productId: id, seats }]
			: []
	})
}

export const loadProduct: TeamInvoiceDeps['loadProduct'] = (productId, locked) =>
	loadTeamInvoiceProduct(
		{
			adapter: courseBuilderAdapter,
			stripe: stripe(),
			purchaseCount: readCapacityPurchaseCount,
			openInvoices: openTeamInvoices,
		},
		productId,
		locked,
	)

/** The same existing-seats count front-desk's pricing facts report. */
async function buyer(email: string, productId: string) {
	const program = Effect.gen(function* () {
		const source = yield* PricingFactsSource
		const user = yield* source.userByEmail(email)
		if (!user) return { existingSeats: 0 }
		const rows = yield* source.purchases(user.id, [productId])
		const fact = existingSeatsFact(rows, productId, `ai-hero:user:${user.id}`)
		return 'value' in fact
			? { existingSeats: fact.value, userId: user.id }
			: null
	})
	return Effect.runPromise(
		program.pipe(
			Effect.provide(
				pricingFactsSourceLayer({
					chargeState: (id) => frontDeskHooks.chargeState(id),
					stripe: stripe(),
					decisionCutover: c5DecisionCutover(),
				}),
			),
			Effect.catch(() => Effect.succeed(null)),
		),
	)
}

const ipLimits = teamIpLimits(redis)
const emailLimit = () =>
	new Ratelimit({
		redis,
		limiter: Ratelimit.slidingWindow(3, '24 h'),
		prefix: 'team_invoice_email',
	})

/**
 * Site-wide ceilings per UTC day. Per-IP and per-email limits cap one sender
 * and one inbox; these cap everyone, so rotating addresses cannot run up an
 * unbounded number of confirm emails or invoices.
 */
export const TEAM_INVOICE_DAILY_CEILINGS = {
	confirmation: 60,
	invoice: 20,
} as const

async function dailyCeiling(
	kind: keyof typeof TEAM_INVOICE_DAILY_CEILINGS,
): Promise<boolean> {
	const day = new Date().toISOString().slice(0, 10)
	const key = `team_invoice_ceiling:${kind}:${day}`
	const used = await redis.incr(key)
	if (used === 1) await redis.expire(key, 2 * 24 * 60 * 60)
	if (used <= TEAM_INVOICE_DAILY_CEILINGS[kind]) return true
	// Tell support once a day, the first time it trips.
	const alerted = await redis.set(`${key}:alerted`, '1', {
		nx: true,
		ex: 2 * 24 * 60 * 60,
	})
	if (alerted === 'OK') {
		await log.warn('team_invoice.ceiling_reached', { kind, day })
		await sendAnEmail({
			Component: BasicEmail,
			componentProps: {
				body: `The self-serve team invoice ceiling for ${kind === 'invoice' ? 'invoices' : 'confirm emails'} (${TEAM_INVOICE_DAILY_CEILINGS[kind]} a day) was reached on ${day}. New requests get "too many requests" until tomorrow (UTC). Check the logs for team_invoice events.`,
				messageType: 'transactional',
			},
			Subject: `Team invoice ceiling reached: ${kind}`,
			To: env.NEXT_PUBLIC_SUPPORT_EMAIL,
			type: 'transactional',
			logAs: { message: 'team-invoice-ceiling', userId: null },
		}).catch(() => undefined)
	}
	return false
}

/** The confirm page for a token. A path segment, so it stays out of query logs. */
export const teamInvoiceConfirmUrl = (token: string) =>
	new URL(`/team-invoice/confirm/${token}`, env.NEXT_PUBLIC_URL).toString()

const priceSource = (productId: string) => teamPriceSourceFor(productId, { appBulk, engine: engine() })

export function teamQuoteServerDeps(): TeamQuoteDeps {
	return {
		now: () => new Date(),
		loadProduct: (productId) => loadTeamQuoteProduct(courseBuilderAdapter, productId),
		priceSource,
		rateLimitIp: ipLimits.quote,
		invoicingEnabled: isTeamInvoicingEnabled,
	}
}

export function teamInvoiceServerDeps(): TeamInvoiceDeps {
	return {
		now: () => new Date(),
		dailyCeiling,
		...teamInvoiceRedisStorage(redis),
		newToken: () => randomBytes(32).toString('base64url'),
		sendConfirmation: async ({ to, productName, seats, token }) => {
			// Only our own words, the product's name and a number: nothing the
			// requester typed reaches their inbox.
			const body = [
				`Someone asked us to send an invoice for **${seats} seats** of **${productName}** to this address.`,
				`[Confirm and send the invoice](${teamInvoiceConfirmUrl(token)})`,
				`The link works for 30 minutes. If you did not ask for this, ignore this email and nothing is sent.`,
			].join('\n\n')
			await sendAnEmail({
				Component: BasicEmail,
				componentProps: {
					body,
					preview: 'Confirm your team invoice',
					messageType: 'transactional',
				},
				Subject: 'Confirm your AI Hero team invoice',
				To: to,
				type: 'transactional',
				logAs: { message: 'team-invoice-confirm', userId: null },
			})
		},
		rateLimit: async ({ ip, email }) => {
			const [byIp, byEmail] = await Promise.all([
				ipLimits.invoice(ip),
				emailLimit().limit(email),
			])
			return byIp && byEmail.success
		},
		loadProduct,
		buyer,
		priceSource,
		invoicingEnabled: isTeamInvoicingEnabled,
		createInvoice: (input) => createAndSendTeamInvoice(stripe(), input),
		forwardRequest: async (request, context) => {
			const body = `
      Invoice request (not sent automatically: ${context.reason})
      Product: ${context.productName ?? request.productId} (${request.productId})
      Seats: ${request.seats}
      Submitted at (UTC): ${context.submittedAt ?? 'not recorded'}
      ${context.orderKey ? `Order key: ${context.orderKey}` : ''}
      Locked price: ${context.priceLock ? `$${(context.priceLock.unitAmount / 100).toFixed(2)} USD per seat, $${(context.priceLock.amount / 100).toFixed(2)} USD total (sale coupon ${context.priceLock.saleCouponId})` : 'none'}
      Company: ${request.companyName}
      Billing email: ${request.billingEmail}
      Terms: ${request.terms}
      PO: ${request.poNumber ?? 'none'}
      Tax ID: ${request.taxId ?? 'none'}
      Address: ${
				request.address?.line1
					? [
							request.address.line1,
							request.address.line2,
							request.address.city,
							request.address.state,
							request.address.postalCode,
							request.address.country,
						]
							.filter(Boolean)
							.join(', ')
					: 'none'
			}
      Page: ${context.location ?? 'N/A'}
    `
			await sendAnEmail({
				Component: BasicEmail,
				componentProps: { body, messageType: 'transactional' },
				Subject: `Team invoice request: ${request.companyName} (${request.seats} seats)`,
				To: env.NEXT_PUBLIC_SUPPORT_EMAIL,
				ReplyTo: request.billingEmail,
				type: 'transactional',
				logAs: { message: 'team-invoice-request', userId: null },
			})
		},
		log: (event, data) => event === 'team_invoice.lock_rejected' || event === 'team_invoice.reconcile_required' ? log.warn(event, data) : log.info(event, data),
	}
}
