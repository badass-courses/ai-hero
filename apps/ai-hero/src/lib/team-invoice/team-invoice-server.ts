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
import { sendAnEmail } from '@coursebuilder/utils/send-an-email'
import { Ratelimit } from '@upstash/ratelimit'
import { Effect } from 'effect'

import { price as enginePrice } from '@ai-hero/front-desk-support/pricing'

import { formatPricesForProduct } from '@coursebuilder/commerce'
import type { StripePaymentAdapter } from '@coursebuilder/commerce/stripe-provider'

import {
	ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL,
	readAcceptedTeamInvoice,
} from './accepted-team-invoice'
import {
	CONFIRM_TTL_SECONDS,
	SELF_SERVE_TEAM_INVOICE_SOURCE,
	teamInvoiceOrderKey,
	type PendingTeamInvoice,
	type TeamInvoiceDeps,
	type TeamInvoiceProduct,
} from './create-team-invoice'
import { loadTeamInvoiceProduct } from './load-product'
import type { TeamInvoiceResult } from './schema'
import { createAndSendTeamInvoice } from './stripe-team-invoice'
import type { OpenTeamInvoice } from './team-invoice-expiry'
import {
	appBulkPriceSource,
	enginePriceSource,
	teamInvoicingEnabled,
	teamPriceSourceFor,
	type DefaultSaleCoupon,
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

/** The site-wide sale checkout applies on its own, or null. */
async function defaultSaleCoupon(
	productId: string,
): Promise<DefaultSaleCoupon | null> {
	const result = await courseBuilderAdapter.getDefaultCoupon([productId])
	const merchantCoupon = result?.defaultMerchantCoupon
	const stripeCouponId = merchantCoupon?.identifier
	if (!result || !merchantCoupon || !stripeCouponId) return null
	return {
		merchantCouponId: merchantCoupon.id,
		couponId: result.defaultCoupon.id,
		stripeCouponId,
		percentageDiscount: merchantCoupon.percentageDiscount
			? Number(merchantCoupon.percentageDiscount)
			: null,
		amountDiscount: merchantCoupon.amountDiscount ?? null,
	}
}

const appBulk: TeamPriceSource = appBulkPriceSource({
	formatPrice: (request, sale) =>
		formatPricesForProduct({
			productId: request.productId,
			quantity: request.quantity,
			// The buyer's own bulk purchase counts toward the ladder, and the
			// default sale is in play, exactly as checkout and the team card
			// count them. No PPP: a team invoice is not a regional price.
			userId: request.userId,
			...(sale
				? {
						merchantCouponId: sale.merchantCouponId,
						usedCouponId: sale.couponId,
					}
				: {}),
			autoApplyPPP: false,
			ctx: courseBuilderAdapter,
		}),
	stripeCouponIdFor: async (merchantCouponId) =>
		(await courseBuilderAdapter.getMerchantCoupon(merchantCouponId))
			?.identifier ?? null,
	defaultSaleCoupon,
})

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

export const loadProduct = (productId: string) =>
	loadTeamInvoiceProduct(
		{
			adapter: courseBuilderAdapter,
			stripe: stripe(),
			purchaseCount: readCapacityPurchaseCount,
			openInvoices: openTeamInvoices,
		},
		productId,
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

const ipLimit = () =>
	new Ratelimit({
		redis,
		limiter: Ratelimit.slidingWindow(5, '24 h'),
		prefix: 'team_invoice_ip',
	})
const emailLimit = () =>
	new Ratelimit({
		redis,
		limiter: Ratelimit.slidingWindow(3, '24 h'),
		prefix: 'team_invoice_email',
	})

const RESULT_TTL_SECONDS = 2 * 24 * 60 * 60
const LOCK_TTL_SECONDS = 120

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
		}).catch(() => undefined)
	}
	return false
}

const pendingKey = (token: string) => `team_invoice_pending:${token}`
const recoveryKey = (token: string) => `team_invoice_recovery:${token}`
const acceptedKey = (orderKey: string) => `${orderKey}:accepted`
const tokenPattern = /^[\w-]{32,64}$/
const orderKeyPattern = /^team-invoice-[0-9a-f]{32}$/
const acceptedExpiresAt = ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL / 1000

const readAccepted = async (orderKey: string) => {
	if (!orderKeyPattern.test(orderKey)) return null
	const order = readAcceptedTeamInvoice(
		await redis.get<unknown>(acceptedKey(orderKey)),
	)
	return order &&
		teamInvoiceOrderKey(order.request, new Date(order.startedAt)) === orderKey
		? order
		: null
}

/** The confirm page for a token. A path segment, so it stays out of query logs. */
export const teamInvoiceConfirmUrl = (token: string) =>
	new URL(`/team-invoice/confirm/${token}`, env.NEXT_PUBLIC_URL).toString()

export function teamInvoiceServerDeps(): TeamInvoiceDeps {
	return {
		now: () => new Date(),
		dailyCeiling,
		pending: {
			put: async (token, order) => {
				await redis.set(pendingKey(token), order, { ex: CONFIRM_TTL_SECONDS })
			},
			get: async (token) => {
				if (!tokenPattern.test(token)) return null
				const pending = await redis.get<PendingTeamInvoice | string>(
					pendingKey(token),
				)
				return typeof pending === 'string' ? readAccepted(pending) : pending
			},
		},
		accepted: {
			get: readAccepted,
			putIfAbsent: async (orderKey, order) =>
				(await redis.set(acceptedKey(orderKey), order, {
					nx: true,
					exat: acceptedExpiresAt,
				})) === 'OK',
			bind: async (token, orderKey) => {
				await redis.set(recoveryKey(token), orderKey, {
					exat: acceptedExpiresAt,
				})
				await redis.set(pendingKey(token), orderKey, {
					exat: Math.min(
						Math.floor(Date.now() / 1000) + CONFIRM_TTL_SECONDS,
						acceptedExpiresAt,
					),
				})
			},
			findForRecovery: async (token) => {
				if (!tokenPattern.test(token)) return null
				const orderKey = await redis.get<unknown>(recoveryKey(token))
				return typeof orderKey === 'string' ? readAccepted(orderKey) : null
			},
			firstAttempt: async (orderKey, now) => {
				const key = `${orderKey}:first-attempt`
				const at = now.getTime()
				const saved = await redis.set(key, at, {
					nx: true,
					exat: acceptedExpiresAt,
				})
				if (saved === 'OK') return at
				const prior = await redis.get<unknown>(key)
				if (typeof prior !== 'number' || !Number.isSafeInteger(prior)) {
					throw new Error('Cannot read first attempt for accepted invoice')
				}
				return prior
			},
		},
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
			})
		},
		rateLimit: async ({ ip, email }) => {
			const [byIp, byEmail] = await Promise.all([
				ipLimit().limit(ip),
				emailLimit().limit(email),
			])
			return byIp.success && byEmail.success
		},
		idempotency: {
			get: (orderKey) => redis.get<TeamInvoiceResult>(`${orderKey}:result`),
			lock: async (orderKey) =>
				(await redis.set(`${orderKey}:lock`, '1', {
					nx: true,
					ex: LOCK_TTL_SECONDS,
				})) === 'OK',
			unlock: async (orderKey) => {
				await redis.del(`${orderKey}:lock`)
			},
			set: async (orderKey, result, retainUntil) => {
				await redis.set(
					`${orderKey}:result`,
					result,
					retainUntil
						? { exat: Math.floor(retainUntil / 1000) }
						: { ex: RESULT_TTL_SECONDS },
				)
			},
		},
		loadProduct,
		buyer,
		priceSource: (productId) =>
			teamPriceSourceFor(productId, { appBulk, engine: engine() }),
		invoicingEnabled: isTeamInvoicingEnabled,
		createInvoice: (input) => createAndSendTeamInvoice(stripe(), input),
		forwardRequest: async (request, context) => {
			const body = `
      Invoice request (not sent automatically: ${context.reason})
      Product: ${context.productName ?? request.productId} (${request.productId})
      Seats: ${request.seats}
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
			})
		},
		log: (event, data) => log.info(event, data),
	}
}
