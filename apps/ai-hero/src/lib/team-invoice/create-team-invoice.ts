import { createHash } from 'node:crypto'

import {
	acceptYearEndTeamInvoice,
	inYearEndTeamSaleWindow,
	isYearEndTeamProduct,
	retainAcceptedTeamInvoiceUntil,
	TEAM_INVOICE_RECONCILE_AFTER_MS,
	type AcceptedTeamInvoice,
	type AcceptedTeamInvoiceReceipt,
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
	stripeTaxBehavior?: AcceptedTeamInvoice['priceLock']['stripeTaxBehavior']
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
		attemptedAt: (orderKey: string) => Promise<number | null>
		finish: (orderKey: string, receipt: AcceptedTeamInvoiceReceipt, retainUntil: number) => Promise<void>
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
	loadProduct: (productId: string, locked?: AcceptedTeamInvoice['priceLock']) => Promise<TeamInvoiceProduct | null>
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
		context: { productName?: string; reason: string; location?: string; submittedAt?: string; orderKey?: string; priceLock?: AcceptedTeamInvoice['priceLock'] },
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
	product: { product: { id: string; fields?: { slug?: string | null } } }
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
	product: TeamInvoiceProduct | null,
	reason: string,
	location?: string,
	priceLock?: AcceptedTeamInvoice['priceLock'],
	submittedAt?: string,
	orderKey?: string,
): Promise<TeamInvoiceResult> {
	await deps.forwardRequest(request, {
		productName: product?.product.name,
		reason,
		location,
		...(priceLock && { priceLock }),
		...(submittedAt && { submittedAt }),
		...(orderKey && { orderKey }),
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
): Promise<{ kind: 'recovery-requested' } | { kind: 'support-requested' }> {
	// Unknown tokens and suppressed sends get the same generic answer. A
	// support handoff confirms only that we'll help, not any order details.
	const result = { kind: 'recovery-requested' } as const
	const order = await deps.accepted.findForRecovery(token)
	if (!order) return result
	const now = deps.now()
	if (now.getTime() >= retainAcceptedTeamInvoiceUntil(order.priceLock)) return result
	const { request } = order
	if (!(await deps.rateLimit({ ip: context.ip, email: request.billingEmail })))
		return result
	const orderKey = teamInvoiceOrderKey(request, new Date(order.startedAt))
	if (await deps.idempotency.get(orderKey)) return result
	const attemptedAt = await deps.accepted.attemptedAt(orderKey)
	if (attemptedAt !== null && now.getTime() - attemptedAt >= TEAM_INVOICE_RECONCILE_AFTER_MS) {
		if (!(await deps.dailyCeiling('confirmation'))) return result
		await deps.log('team_invoice.reconcile_required', { orderKey })
		await forwardToSupport(deps, request, null, 'reconcile-required', order.location, order.priceLock, order.startedAt, orderKey)
		return { kind: 'support-requested' }
	}
	if (!deps.invoicingEnabled(request.productId)) return result
	const product = await deps.loadProduct(request.productId, order.priceLock)
	if (!product || !saleStateFor(product, request.seats, now).onSale)
		return result
	if (!(await deps.dailyCeiling('confirmation'))) return result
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

	const yearEndProduct = isYearEndTeamProduct(request.productId)
	const inSaleWindow = yearEndProduct && inYearEndTeamSaleWindow(now)
	const orderKey = teamInvoiceOrderKey(request, now)
	const order = { request, location: input.location, startedAt: now.toISOString() }
	const rejectLock = async (reason: string, catalog: TeamInvoiceProduct | null) => {
		await deps.log('team_invoice.lock_rejected', { orderKey, productId: request.productId, reason })
		return forwardToSupport(deps, request, catalog, 'sale-lock-rejected', input.location, undefined, order.startedAt, orderKey)
	}
	const alreadySent = () => ({ kind: 'sent' } as const)
	let accepted: AcceptedTeamInvoice | null = null
	if (yearEndProduct) {
		try {
			if ((await deps.idempotency.get(orderKey))?.kind === 'sent') return alreadySent()
			accepted = await deps.accepted.get(orderKey)
		} catch (error) {
			if (!inSaleWindow) throw error
			return rejectLock('lock-storage-unavailable', null)
		}
	}

	let product: TeamInvoiceProduct | null
	try {
		product = await deps.loadProduct(request.productId, accepted?.priceLock)
	} catch (error) {
		if (!inSaleWindow) throw error
		return rejectLock('catalog-unavailable', null)
	}
	if (!product) return inSaleWindow ? rejectLock('catalog-missing', null) : { kind: 'not-on-sale' }

	const sale = saleStateFor(product, request.seats, now)
	if (!sale.onSale) {
		// No invoice for a product that is not on sale. An upcoming one still
		// takes the request, so the buyer is first in line when seats open.
		return REQUESTABLE_REASONS.has(sale.reason)
			? forwardToSupport(deps, request, product, sale.reason, input.location, undefined, now.toISOString())
			: inSaleWindow ? rejectLock(sale.reason, product) : { kind: 'not-on-sale' }
	}
	if (!deps.invoicingEnabled(request.productId)) {
		return forwardToSupport(
			deps,
			request,
			product,
			'invoicing-disabled',
			input.location,
			undefined,
			now.toISOString(),
		)
	}

	if (!(await deps.dailyCeiling('confirmation'))) {
		await deps.log('team_invoice.ceiling', { kind: 'confirmation' })
		return { kind: 'rate-limited' }
	}

	if (!accepted && yearEndProduct) {
		// Do not let an unverified billing inbox select buyer-specific pricing.
		const price = await Promise.resolve()
			.then(() => publicTeamPrice(deps.priceSource(request.productId), {
				productId: request.productId,
				quantity: request.seats,
				listUnitAmount: product.listUnitAmount,
				at: now,
			}))
			.catch((): TeamPrice => ({ kind: 'unavailable', reason: 'app-price-error' }))
		if (price.kind !== 'priced') {
			if (price.fixedSale || inSaleWindow) return rejectLock(price.reason, product)
		} else {
			const decision = acceptYearEndTeamInvoice({
				...order,
				price,
				catalog: product,
				due: teamInvoiceDue(request.terms, product.product, now),
				productSlug: product.product.fields?.slug ?? undefined,
			})
			if (decision.kind === 'rejected') return rejectLock(decision.reason, product)
			if (decision.kind === 'no-fixed-sale' && inSaleWindow) return rejectLock('no-fixed-sale', product)
			if (decision.kind === 'accepted') {
				const candidate = decision.order
				let inserted: boolean
				try {
					inserted = await deps.accepted.putIfAbsent(orderKey, candidate)
					accepted = inserted ? candidate : await deps.accepted.get(orderKey)
					if (!accepted && (await deps.idempotency.get(orderKey))?.kind === 'sent') return alreadySent()
				} catch {
					return rejectLock('lock-storage-unavailable', product)
				}
				if (!accepted) return rejectLock('accepted-order-missing', product)
				if (inserted) {
					await deps.log('team_invoice.price_accepted', {
						orderKey,
						productId: request.productId,
						seats: request.seats,
						acceptedAt: accepted.startedAt,
						...accepted.priceLock,
					})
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

function lockedPriceFor({ priceLock }: AcceptedTeamInvoice): Extract<TeamPrice, { kind: 'priced' }> {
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
		const accepted = isYearEndTeamProduct(request.productId)
			? await deps.accepted.get(orderKey)
			: null
		if (pending.priceLock && !accepted) return { kind: 'expired' }
		const product = await deps.loadProduct(request.productId, accepted?.priceLock)
		if (!product) return { kind: 'not-on-sale' }
		const sale = saleStateFor(product, request.seats, now)
		if (!sale.onSale) return { kind: 'not-on-sale' }
		if (!deps.invoicingEnabled(request.productId)) {
			return forwardToSupport(
				deps,
				request,
				product,
				'invoicing-disabled',
				pending.location,
				accepted?.priceLock,
				pending.startedAt,
			)
		}
		if (!(await deps.dailyCeiling('invoice'))) {
			await deps.log('team_invoice.ceiling', { kind: 'invoice' })
			return { kind: 'rate-limited' }
		}

		if (accepted) return await confirmAcceptedTeamInvoice(orderKey, accepted, now, deps)
		// A legacy token minted during the campaign cannot become a list-price invoice.
		if (isYearEndTeamProduct(request.productId) && inYearEndTeamSaleWindow(new Date(pending.startedAt))) {
			await deps.log('team_invoice.lock_rejected', { orderKey, productId: request.productId, reason: 'unlocked-sale-token' })
			return forwardToSupport(deps, request, product, 'sale-lock-rejected', pending.location, undefined, pending.startedAt, orderKey)
		}
		const price = await freshPriceFor(request, product, deps)
		if (price.kind !== 'priced') {
			await deps.log('team_invoice.price_unavailable', {
				productId: request.productId,
				reason: price.reason,
			})
			return { kind: 'price-unavailable' }
		}

		return await sendTeamInvoice(deps, request, {
			product,
			price,
			orderKey,
			due: teamInvoiceDue(request.terms, product.product, now),
			stripePriceId: product.stripePriceId,
			stripeProductId: product.stripeProductId,
		})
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

type InvoiceSender = Pick<TeamInvoiceDeps, 'accepted' | 'createInvoice' | 'idempotency' | 'log' | 'extraMetadata'>

/** Called with the order mutex held, from buyer or reconciled operator confirm. */
async function confirmAcceptedTeamInvoice(
	orderKey: string,
	accepted: AcceptedTeamInvoice,
	now: Date,
	deps: InvoiceSender,
): Promise<TeamInvoiceResult> {
	const { request, priceLock } = accepted
	const retainUntil = retainAcceptedTeamInvoiceUntil(priceLock)
	if (now.getTime() >= retainUntil) return { kind: 'expired' }
	const firstAttempt = await deps.accepted.firstAttempt(orderKey, now, retainUntil)
	// Stripe can discard idempotency keys after 24 hours.
	if (now.getTime() - firstAttempt >= TEAM_INVOICE_RECONCILE_AFTER_MS) {
		await deps.log('team_invoice.reconcile_required', { orderKey })
		return { kind: 'reconcile-required' }
	}
	return sendTeamInvoice(deps, request, {
		orderKey,
		product: { product: { id: request.productId, fields: { slug: accepted.productSlug } } },
		price: lockedPriceFor(accepted),
		due: accepted.due ?? { kind: 'days', days: DAYS_UNTIL_DUE[request.terms] },
		stripePriceId: priceLock.stripePriceId,
		stripeProductId: priceLock.stripeProductId,
		lockedListUnitAmount: priceLock.listUnitAmount,
		lockedTaxBehavior: priceLock.stripeTaxBehavior,
		lockedReceipt: { retainUntil, unitAmount: priceLock.unitAmount, currency: priceLock.currency },
		extra: { lockedAt: accepted.startedAt, saleCouponId: priceLock.saleCouponId },
	})
}

/** An operator can retry an already attempted order, never an unverified one. */
export async function retryStuckTeamInvoice(
	orderKey: string,
	deps: InvoiceSender & { now: () => Date },
	reconcile: (order: AcceptedTeamInvoice) => Promise<void>,
): Promise<TeamInvoiceResult> {
	if (!(await deps.idempotency.lock(orderKey))) throw new Error('Order is busy; inspect again before retrying')
	try {
		const completed = await deps.idempotency.get(orderKey)
		if (completed) return completed
		const order = await deps.accepted.get(orderKey)
		if (!order) return { kind: 'expired' }
		await reconcile(order)
		return await confirmAcceptedTeamInvoice(orderKey, order, deps.now(), deps)
	} finally {
		await deps.idempotency.unlock(orderKey)
	}
}

async function sendTeamInvoice(
	deps: InvoiceSender,
	request: TeamInvoiceRequest,
	input: Pick<CreateTeamInvoiceInput, 'orderKey' | 'due' | 'stripePriceId' | 'stripeProductId' | 'lockedListUnitAmount' | 'lockedTaxBehavior'> & {
		product: Parameters<typeof teamInvoiceMetadata>[0]['product']
		price: Extract<TeamPrice, { kind: 'priced' }>
		lockedReceipt?: Pick<AcceptedTeamInvoiceReceipt, 'unitAmount' | 'currency'> & { retainUntil: number }
		extra?: Record<string, string>
	},
): Promise<TeamInvoiceResult> {
	const { orderKey, product, price, lockedReceipt, extra, ...stripeInput } = input
	const invoice = await deps.createInvoice({
		...stripeInput,
		orderKey,
		billingEmail: request.billingEmail,
		companyName: request.companyName,
		address: request.address,
		taxId: request.taxId,
		poNumber: request.poNumber,
		quantity: request.seats,
		discount: price.discount,
		expectedTotal: price.amount,
		metadata: teamInvoiceMetadata({
			request,
			product,
			orderKey,
			policy: price.policy,
			priceSource: price.source,
			extra: { ...deps.extraMetadata, ...extra },
		}),
	})
	const result: TeamInvoiceResult = { kind: 'sent', email: request.billingEmail }
	if (lockedReceipt) {
		const { retainUntil, ...amounts } = lockedReceipt
		await deps.accepted.finish(orderKey, { kind: 'sent', invoiceId: invoice.invoiceId, amount: price.amount, ...amounts }, retainUntil)
	} else {
		await deps.idempotency.set(orderKey, result)
	}
	await deps.log('team_invoice.sent', {
		orderKey,
		productId: request.productId,
		seats: request.seats,
		invoiceId: invoice.invoiceId,
		total: invoice.total,
		policy: price.policy,
	})
	return result
}
