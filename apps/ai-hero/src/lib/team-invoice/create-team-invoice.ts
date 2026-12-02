import { createHash } from 'node:crypto'

import {
	acceptYearEndTeamInvoice,
	isYearEndTeamProduct,
	retainAcceptedTeamInvoiceUntil,
	type AcceptedTeamInvoice,
} from './accepted-team-invoice'
import {
	REQUESTABLE_REASONS,
	teamSaleState,
	type TeamSaleProduct,
} from './sale-state'
import {
	DAYS_UNTIL_DUE,
	TEAM_INVOICE_MAX_SEATS,
	teamInvoiceSchema,
	type TeamInvoiceFormInput,
	type TeamInvoiceRequest,
	type TeamInvoiceResult,
	type TeamInvoiceTerms,
} from './schema'
import {
	TeamInvoiceTotalMismatch,
	type CreateTeamInvoiceInput,
	type CreatedTeamInvoice,
	type TeamInvoiceDue,
} from './stripe-team-invoice'
import { publicTeamPrice, type TeamPrice, type TeamPriceSource } from './team-price-source'

/** `source` on every self-serve invoice, read by fulfillment and support. */
export const SELF_SERVE_TEAM_INVOICE_SOURCE = 'self_serve_team_invoice'

/** Faster than this is a script, not a person filling in billing details. */
const MIN_FILL_MS = 3_000
/** Older than this, the page is stale; ask for a reload. */
const MAX_FILL_MS = 60 * 60 * 1000
/** How long the emailed confirm link works. */
export const CONFIRM_TTL_SECONDS = 30 * 60
const DAY_MS = 24 * 60 * 60 * 1000

export type TeamInvoiceProduct = {
	product: TeamSaleProduct & {
		name?: string
		fields?: TeamSaleProduct['fields'] & { slug?: string | null }
	}
	purchaseCount: number
	/**
	 * Seats on open self-serve invoices for a limited product. They count
	 * against what is left, so open invoices cannot oversell it together.
	 */
	heldSeats: number
	stripePriceId: string
	stripeProductId: string
	/** Retail per-seat price in cents, read from the Stripe price. */
	listUnitAmount: number
}

/** A validated order waiting for its billing email's owner to confirm it. */
export type PendingTeamInvoice = {
	request: TeamInvoiceRequest
	location?: string
	/** ISO time the order was started; its UTC day is part of the order key. */
	startedAt: string
	priceLock?: AcceptedTeamInvoice['priceLock']
}

export type TeamInvoiceDeps = {
	now: () => Date
	/** True when every key is under its limit. */
	rateLimit: (keys: { ip: string; email: string }) => Promise<boolean>
	/**
	 * Site-wide daily ceilings, on confirm emails and on invoices. False when
	 * the ceiling is reached; the server tells support the first time a day.
	 */
	dailyCeiling: (kind: 'confirmation' | 'invoice') => Promise<boolean>
	pending: {
		put: (token: string, order: PendingTeamInvoice) => Promise<void>
		get: (token: string) => Promise<PendingTeamInvoice | null>
	}
	/** Accepted order and recovery locator outlive the verification token. */
	accepted: {
		get: (orderKey: string) => Promise<AcceptedTeamInvoice | null>
		putIfAbsent: (
			orderKey: string,
			order: AcceptedTeamInvoice,
		) => Promise<boolean>
		bind: (token: string, orderKey: string, retainUntil: number) => Promise<void>
		findForRecovery: (token: string) => Promise<AcceptedTeamInvoice | null>
		/** Persist the first Stripe attempt, including when the result is uncertain. */
		firstAttempt: (orderKey: string, now: Date, retainUntil: number) => Promise<number>
	}
	/** An unguessable confirm token. */
	newToken: () => string
	/**
	 * Emails the billing address a link to confirm. Carries the product name,
	 * the seat count and the link, never a word the requester wrote.
	 */
	sendConfirmation: (input: {
		to: string
		productName: string
		seats: number
		token: string
	}) => Promise<void>
	idempotency: {
		get: (orderKey: string) => Promise<TeamInvoiceResult | null>
		/** False when another request holds the order. */
		lock: (orderKey: string) => Promise<boolean>
		unlock: (orderKey: string) => Promise<void>
		set: (
			orderKey: string,
			result: TeamInvoiceResult,
			retainUntil?: number,
		) => Promise<void>
	}
	loadProduct: (productId: string) => Promise<TeamInvoiceProduct | null>
	/**
	 * Bulk seats this email already bought for the product, plus the app user.
	 * Null when the count is not knowable; the order then fails closed.
	 */
	buyer: (
		email: string,
		productId: string,
	) => Promise<{ existingSeats: number; userId?: string } | null>
	priceSource: (productId: string) => TeamPriceSource
	invoicingEnabled: (productId: string) => boolean
	createInvoice: (input: CreateTeamInvoiceInput) => Promise<CreatedTeamInvoice>
	/** Hands an order the app cannot invoice yet to support, by email. */
	forwardRequest: (
		request: TeamInvoiceRequest,
		context: { productName?: string; reason: string; location?: string; priceLock?: AcceptedTeamInvoice['priceLock'] },
	) => Promise<void>
	log: (event: string, data: Record<string, unknown>) => Promise<void> | void
	/** Extra invoice metadata, e.g. the sandbox rig labels. */
	extraMetadata?: Record<string, string>
}

/**
 * One order per whole request and UTC day. Every field is in the hash, so an
 * exact resubmit is the same order and a corrected one is a new order.
 */
export function teamInvoiceOrderKey(
	request: TeamInvoiceRequest,
	startedAt: Date,
): string {
	const normalized = {
		productId: request.productId,
		billingEmail: request.billingEmail.toLowerCase(),
		seats: request.seats,
		companyName: request.companyName,
		address: request.address ?? null,
		taxId: request.taxId ?? null,
		poNumber: request.poNumber ?? null,
		terms: request.terms,
		day: startedAt.toISOString().slice(0, 10),
	}
	const digest = createHash('sha256')
		.update(JSON.stringify(normalized))
		.digest('hex')
		.slice(0, 32)
	return `team-invoice-${digest}`
}

/**
 * When the invoice falls due. Before cohort or live enrollment closes, the
 * due date is capped at close (due on receipt inside the last day). Once
 * enrollment has closed, org team invoices use the selected payment terms.
 */
export function teamInvoiceDue(
	terms: TeamInvoiceTerms,
	product: TeamSaleProduct,
	now: Date,
): TeamInvoiceDue {
	const days = DAYS_UNTIL_DUE[terms]
	const closes = product.fields?.closeEnrollment
		? new Date(product.fields.closeEnrollment)
		: null
	const windowed = product.type === 'cohort' || product.type === 'live'
	if (!windowed || !closes || closes <= now || days === 0)
		return { kind: 'days', days }
	if (now.getTime() + days * DAY_MS <= closes.getTime()) {
		return { kind: 'days', days }
	}
	if (closes.getTime() - now.getTime() < DAY_MS)
		return { kind: 'days', days: 0 }
	return { kind: 'date', at: Math.floor(closes.getTime() / 1000) }
}

export function teamInvoiceMetadata(input: {
	request: TeamInvoiceRequest
	product: TeamInvoiceProduct
	orderKey: string
	policy: string
	priceSource: string
	extra?: Record<string, string>
}): Record<string, string> {
	const { request, product } = input
	return {
		...input.extra,
		source: SELF_SERVE_TEAM_INVOICE_SOURCE,
		medium: 'team_invoice',
		campaign: 'team_sale',
		app: 'ai-hero',
		productId: product.product.id,
		...(product.product.fields?.slug
			? { productSlug: product.product.fields.slug }
			: {}),
		seats: String(request.seats),
		companyName: request.companyName,
		terms: request.terms,
		policy: input.policy,
		priceSource: input.priceSource,
		orderKey: input.orderKey,
		...(request.poNumber ? { poNumber: request.poNumber } : {}),
	}
}

const firstIssue = (error: { issues: { message: string }[] }) =>
	error.issues[0]?.message ?? 'Check the form and try again'

/** Forwards an order to support and says so. */
async function forwardToSupport(
	deps: TeamInvoiceDeps,
	request: TeamInvoiceRequest,
	product: TeamInvoiceProduct,
	reason: string,
	location?: string,
	priceLock?: AcceptedTeamInvoice['priceLock'],
): Promise<TeamInvoiceResult> {
	await deps.forwardRequest(request, {
		productName: product.product.name,
		reason,
		location,
		...(priceLock && { priceLock }),
	})
	await deps.log('team_invoice.requested', {
		productId: request.productId,
		seats: request.seats,
		reason,
	})
	return {
		kind: 'requested',
		email: request.billingEmail,
		when: REQUESTABLE_REASONS.has(reason) ? 'seats-open' : 'working-day',
	}
}

const saleStateFor = (product: TeamInvoiceProduct, seats: number, now: Date) =>
	teamSaleState(product.product, {
		now,
		purchaseCount: product.purchaseCount + product.heldSeats,
		seats,
	})

async function emailConfirmation(
	order: PendingTeamInvoice,
	product: TeamInvoiceProduct,
	deps: TeamInvoiceDeps,
): Promise<void> {
	const { request } = order
	const token = deps.newToken()
	if (order.priceLock) {
		await deps.accepted.bind(
			token,
			teamInvoiceOrderKey(request, new Date(order.startedAt)),
			retainAcceptedTeamInvoiceUntil(order.priceLock),
		)
	} else {
		await deps.pending.put(token, order)
	}
	await deps.sendConfirmation({
		to: request.billingEmail,
		productName: product.product.name ?? 'AI Hero',
		seats: request.seats,
		token,
	})
	await deps.log('team_invoice.confirm_sent', {
		productId: request.productId,
		seats: request.seats,
	})
}

/** Only a POST requests another link; the old token never authorizes an invoice. */
export async function recoverTeamInvoice(
	token: string,
	context: { ip: string },
	deps: TeamInvoiceDeps,
): Promise<{ kind: 'recovery-requested' }> {
	// Same outward response for unknown tokens and suppressed sends. No order
	// data (not even the inbox name) leaves the server.
	const result = { kind: 'recovery-requested' } as const
	const order = await deps.accepted.findForRecovery(token)
	if (!order) return result
	const now = deps.now()
	if (now.getTime() >= retainAcceptedTeamInvoiceUntil(order.priceLock)) return result
	const { request } = order
	if (!(await deps.rateLimit({ ip: context.ip, email: request.billingEmail })))
		return result
	if (!deps.invoicingEnabled(request.productId)) return result
	const product = await deps.loadProduct(request.productId)
	if (!product || !saleStateFor(product, request.seats, now).onSale)
		return result
	if (!(await deps.dailyCeiling('confirmation'))) return result
	const orderKey = teamInvoiceOrderKey(request, new Date(order.startedAt))
	if (await deps.idempotency.get(orderKey)) return result
	await emailConfirmation(order, product, deps)
	return result
}

/**
 * Validate the request and email a link. The active year-end sale price is
 * captured before the email goes out. No Stripe writes happen until confirm.
 */
export async function startTeamInvoice(
	input: TeamInvoiceFormInput & { location?: string },
	context: { ip: string },
	deps: TeamInvoiceDeps,
): Promise<TeamInvoiceResult> {
	const now = deps.now()
	const email = String(input.billingEmail ?? '')
		.trim()
		.toLowerCase()

	// Bots get the answer they expect and nothing else, as the inquiry form does.
	if (input.website) {
		await deps.log('team_invoice.spam.honeypot', { ip: context.ip })
		return { kind: 'confirm-sent', email }
	}
	const elapsed = now.getTime() - new Date(input.timestamp).getTime()
	if (!(elapsed >= MIN_FILL_MS)) {
		await deps.log('team_invoice.spam.timing', { ip: context.ip, elapsed })
		return { kind: 'confirm-sent', email }
	}
	if (elapsed > MAX_FILL_MS) {
		return {
			kind: 'invalid',
			message: 'This form is out of date. Reload the page and try again.',
		}
	}

	if (Number(input.seats) > TEAM_INVOICE_MAX_SEATS)
		return { kind: 'contact-us' }
	const parsed = teamInvoiceSchema.safeParse(input)
	if (!parsed.success) {
		return { kind: 'invalid', message: firstIssue(parsed.error) }
	}
	const request = parsed.data

	if (
		!(await deps.rateLimit({ ip: context.ip, email: request.billingEmail }))
	) {
		await deps.log('team_invoice.ratelimited', { ip: context.ip })
		return { kind: 'rate-limited' }
	}

	const product = await deps.loadProduct(request.productId)
	if (!product) return { kind: 'not-on-sale' }

	const sale = saleStateFor(product, request.seats, now)
	if (!sale.onSale) {
		// No invoice for a product that is not on sale. An upcoming one still
		// takes the request, so the buyer is first in line when seats open.
		return REQUESTABLE_REASONS.has(sale.reason)
			? forwardToSupport(deps, request, product, sale.reason, input.location)
			: { kind: 'not-on-sale' }
	}
	if (!deps.invoicingEnabled(request.productId)) {
		return forwardToSupport(
			deps,
			request,
			product,
			'invoicing-disabled',
			input.location,
		)
	}

	if (!(await deps.dailyCeiling('confirmation'))) {
		await deps.log('team_invoice.ceiling', { kind: 'confirmation' })
		return { kind: 'rate-limited' }
	}

	const order = {
		request,
		location: input.location,
		startedAt: now.toISOString(),
	}
	const orderKey = teamInvoiceOrderKey(request, now)
	let accepted = isYearEndTeamProduct(request.productId)
		? await deps.accepted.get(orderKey)
		: null
	if (!accepted && isYearEndTeamProduct(request.productId)) {
		// Do not let an unverified billing inbox select buyer-specific pricing.
		const price = await publicTeamPrice(deps.priceSource(request.productId), {
			productId: request.productId,
			quantity: request.seats,
			listUnitAmount: product.listUnitAmount,
			at: now,
		}).catch((): TeamPrice => ({ kind: 'unavailable', reason: 'app-price-error' }))
		if (price.kind !== 'priced') {
			// Preserve the previous confirmation flow during a pricing outage.
			await deps.log('team_invoice.lock_rejected', { orderKey, productId: request.productId, reason: price.reason })
		} else {
			const decision = acceptYearEndTeamInvoice({ ...order, price, catalog: product })
			if (decision.kind === 'rejected') {
				await deps.log('team_invoice.lock_rejected', { orderKey, productId: request.productId, reason: decision.reason })
				return forwardToSupport(deps, request, product, 'sale-lock-rejected', input.location)
			}
			if (decision.kind === 'accepted') {
				const candidate = decision.order
				if (await deps.accepted.putIfAbsent(orderKey, candidate)) {
					accepted = candidate
					await deps.log('team_invoice.price_accepted', {
						orderKey,
						productId: request.productId,
						seats: request.seats,
						acceptedAt: candidate.startedAt,
						...candidate.priceLock,
					})
				} else {
					accepted = await deps.accepted.get(orderKey)
					if (!accepted) {
						await deps.log('team_invoice.lock_rejected', { orderKey, productId: request.productId, reason: 'accepted-order-missing' })
						return forwardToSupport(deps, request, product, 'sale-lock-rejected', input.location)
					}
				}
			}
		}
	}
	await emailConfirmation(accepted ?? order, product, deps)
	return { kind: 'confirm-sent', email: request.billingEmail }
}

async function freshPriceFor(
	request: TeamInvoiceRequest,
	product: TeamInvoiceProduct,
	deps: TeamInvoiceDeps,
): Promise<TeamPrice> {
	const buyer = await deps.buyer(request.billingEmail, request.productId)
	if (!buyer) return { kind: 'unavailable', reason: 'existing-seats-unknown' }
	return deps.priceSource(request.productId).price({
		productId: request.productId,
		quantity: request.seats,
		existingSeats: buyer.existingSeats,
		listUnitAmount: product.listUnitAmount,
		...(isYearEndTeamProduct(request.productId) && { at: deps.now() }),
		userId: buyer.userId,
		email: request.billingEmail,
	})
}

function lockedPriceFor({ priceLock }: AcceptedTeamInvoice): TeamPrice {
	return {
		...priceLock,
		kind: 'priced',
		discount: { kind: 'amount-off', amountOff: priceLock.amountOff },
	}
}

/** Recheck eligibility, then invoice either the accepted price or a fresh price. */
export async function confirmTeamInvoice(
	token: string,
	deps: TeamInvoiceDeps,
): Promise<TeamInvoiceResult> {
	const pending = token ? await deps.pending.get(token) : null
	if (!pending) return { kind: 'expired' }
	// Parsed again: a stored order is still input, never trusted as is.
	const parsed = teamInvoiceSchema.safeParse({
		...pending.request,
		timestamp: pending.startedAt,
	})
	if (!parsed.success) return { kind: 'expired' }
	const request = parsed.data
	const now = deps.now()

	const orderKey = teamInvoiceOrderKey(request, new Date(pending.startedAt))
	const previous = await deps.idempotency.get(orderKey)
	if (previous) return previous
	if (!(await deps.idempotency.lock(orderKey))) return { kind: 'error' }

	try {
		const completed = await deps.idempotency.get(orderKey)
		if (completed) return completed
		const product = await deps.loadProduct(request.productId)
		if (!product) return { kind: 'not-on-sale' }
		const sale = saleStateFor(product, request.seats, now)
		if (!sale.onSale) return { kind: 'not-on-sale' }
		const accepted = isYearEndTeamProduct(request.productId)
			? await deps.accepted.get(orderKey)
			: null
		if (pending.priceLock && !accepted) return { kind: 'expired' }
		if (!deps.invoicingEnabled(request.productId)) {
			return forwardToSupport(
				deps,
				request,
				product,
				'invoicing-disabled',
				pending.location,
				accepted?.priceLock,
			)
		}
		if (!(await deps.dailyCeiling('invoice'))) {
			await deps.log('team_invoice.ceiling', { kind: 'invoice' })
			return { kind: 'rate-limited' }
		}

		const price = accepted
			? lockedPriceFor(accepted)
			: await freshPriceFor(request, product, deps)
		if (price.kind !== 'priced') {
			await deps.log('team_invoice.price_unavailable', {
				productId: request.productId,
				reason: price.reason,
			})
			return { kind: 'price-unavailable' }
		}

		const retainUntil = accepted ? retainAcceptedTeamInvoiceUntil(accepted.priceLock) : undefined
		if (retainUntil) {
			const firstAttempt = await deps.accepted.firstAttempt(orderKey, now, retainUntil)
			// Stripe can discard idempotency keys after 24 hours. If a past send
			// has an uncertain outcome, support must reconcile it before retrying.
			if (now.getTime() - firstAttempt >= 20 * 60 * 60 * 1000) {
				await deps.log('team_invoice.reconcile_required', { orderKey })
				return { kind: 'price-unavailable' }
			}
		}

		const invoice = await deps.createInvoice({
			orderKey,
			billingEmail: request.billingEmail,
			companyName: request.companyName,
			address: request.address,
			taxId: request.taxId,
			poNumber: request.poNumber,
			due: teamInvoiceDue(request.terms, product.product, now),
			stripePriceId: accepted?.priceLock.stripePriceId ?? product.stripePriceId,
			stripeProductId: accepted?.priceLock.stripeProductId ?? product.stripeProductId,
			quantity: request.seats,
			discount: price.discount,
			expectedTotal: price.amount,
			metadata: teamInvoiceMetadata({
				request,
				product,
				orderKey,
				policy: price.policy,
				priceSource: price.source,
				extra: {
					...deps.extraMetadata,
					...(accepted && { lockedAt: accepted.startedAt, saleCouponId: accepted.priceLock.saleCouponId }),
				},
			}),
		})

		const result: TeamInvoiceResult = {
			kind: 'sent',
			email: request.billingEmail,
		}
		await deps.idempotency.set(
			orderKey,
			result,
			retainUntil,
		)
		await deps.log('team_invoice.sent', {
			orderKey,
			productId: request.productId,
			seats: request.seats,
			invoiceId: invoice.invoiceId,
			total: invoice.total,
			policy: price.policy,
		})
		return result
	} catch (error) {
		if (error instanceof TeamInvoiceTotalMismatch) {
			await deps.log('team_invoice.total_mismatch', {
				invoiceId: error.invoiceId,
				expected: error.expected,
				actual: error.actual,
			})
			return { kind: 'price-unavailable' }
		}
		await deps.log('team_invoice.error', {
			productId: request.productId,
			message: error instanceof Error ? error.message : String(error),
		})
		return { kind: 'error' }
	} finally {
		await deps.idempotency.unlock(orderKey)
	}
}
