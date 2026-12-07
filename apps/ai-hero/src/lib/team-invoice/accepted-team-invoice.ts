import { AI_CODING_CRASH_COURSE_PRODUCT_ID } from '@/lib/crash-course-purchaser-tag'
import { z } from 'zod'

import { teamInvoiceSchema, type TeamInvoiceRequest } from './schema'
import type { TeamPrice } from './team-price-source'

// Through Dec 31 Pacific and a two-week support buffer, at a minimum.
export const ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL = Date.parse(
	'2027-01-15T08:00:00Z',
)
// Fallback only when the coupon cannot be read. A readable coupon owns its cutoff.
const YEAR_END_TEAM_SALE_OPEN = Date.parse('2026-12-07T08:00:00Z')
export const YEAR_END_TEAM_SALE_CLOSE = Date.parse('2026-12-22T08:00:00Z')
export const inYearEndTeamSaleWindow = (at: Date) =>
	at.getTime() >= YEAR_END_TEAM_SALE_OPEN && at.getTime() < YEAR_END_TEAM_SALE_CLOSE
export const TEAM_INVOICE_RECONCILE_AFTER_MS = 20 * 60 * 60 * 1000
const SUPPORT_BUFFER_MS = 14 * 24 * 60 * 60 * 1000

const acceptedTeamInvoiceSchema = z
	.object({
		request: teamInvoiceSchema,
		location: z.string().optional(),
		startedAt: z.iso.datetime(),
		// Older snapshots predate this field. Crash Course is self-paced, so
		// the legacy due terms were already invariant across retries.
		due: z.discriminatedUnion('kind', [
			z.object({ kind: z.literal('days'), days: z.number().int().nonnegative() }),
			z.object({ kind: z.literal('date'), at: z.number().int().positive() }),
		]).optional(),
		productSlug: z.string().optional(),
		priceLock: z.object({
			currency: z.literal('usd'),
			unitAmount: z.number().int().positive(),
			amount: z.number().int().positive(),
			listUnitAmount: z.number().int().positive(),
			amountOff: z.number().int().positive(),
			policy: z.literal('app-sale:fixed'),
			source: z.literal('app-bulk'),
			saleCouponId: z.string().min(1),
			saleExpiresAt: z.iso.datetime(),
			stripePriceId: z.string().min(1),
			stripeProductId: z.string().min(1),
			stripeTaxBehavior: z.enum(['inclusive', 'exclusive', 'unspecified']).optional(),
		}),
	})
	.refine(
		({ request, startedAt, priceLock: price }) =>
			isYearEndTeamProduct(request.productId) &&
			Date.parse(startedAt) < Date.parse(price.saleExpiresAt) &&
			price.amount === price.unitAmount * request.seats &&
			price.amount + price.amountOff === price.listUnitAmount * request.seats,
	)

export type AcceptedTeamInvoice = z.output<typeof acceptedTeamInvoiceSchema>

const sentReceiptSchema = z.object({
	kind: z.literal('sent'),
	invoiceId: z.string().min(1),
	unitAmount: z.number().int().positive(),
	amount: z.number().int().positive(),
	currency: z.literal('usd'),
})
export type AcceptedTeamInvoiceReceipt = z.output<typeof sentReceiptSchema>
export function readAcceptedTeamInvoiceReceipt(raw: unknown): AcceptedTeamInvoiceReceipt | null {
	const parsed = sentReceiptSchema.safeParse(raw)
	return parsed.success ? parsed.data : null
}

export function readAcceptedTeamInvoice(
	raw: unknown,
): AcceptedTeamInvoice | null {
	const parsed = acceptedTeamInvoiceSchema.safeParse(raw)
	return parsed.success ? parsed.data : null
}

export const isYearEndTeamProduct = (productId: string) =>
	productId === AI_CODING_CRASH_COURSE_PRODUCT_ID

export function retainAcceptedTeamInvoiceUntil(
	priceLock: Pick<AcceptedTeamInvoice['priceLock'], 'saleExpiresAt'>,
): number {
	return Math.max(
		ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL,
		Date.parse(priceLock.saleExpiresAt) + SUPPORT_BUFFER_MS,
	)
}

export function acceptYearEndTeamInvoice(input: {
	request: TeamInvoiceRequest
	location?: string
	startedAt: string
	due?: AcceptedTeamInvoice['due']
	productSlug?: string
	price: Extract<TeamPrice, { kind: 'priced' }>
	catalog: {
		listUnitAmount: number
		stripePriceId: string
		stripeProductId: string
		stripeTaxBehavior?: AcceptedTeamInvoice['priceLock']['stripeTaxBehavior']
	}
}):
	| { kind: 'accepted'; order: AcceptedTeamInvoice }
	| { kind: 'rejected'; reason: string }
	| { kind: 'no-fixed-sale' } {
	const { price, catalog, ...order } = input
	const sale = price.fixedSale
	if (!sale) return { kind: 'no-fixed-sale' }
	if (!sale.couponId || !sale.expiresAt)
		return { kind: 'rejected', reason: 'missing-sale-coupon-id-or-expiry' }
	if (Date.parse(order.startedAt) >= Date.parse(sale.expiresAt))
		return { kind: 'no-fixed-sale' }
	if (
		price.source !== 'app-bulk' ||
		price.policy !== 'app-sale:fixed' ||
		price.discount.kind !== 'amount-off'
	) {
		return { kind: 'rejected', reason: 'fixed-sale-did-not-win' }
	}
	if (
		price.unitAmount !== catalog.listUnitAmount - sale.perSeatOff ||
		price.discount.amountOff !== sale.perSeatOff * order.request.seats
	) {
		return { kind: 'rejected', reason: 'fixed-sale-amount-mismatch' }
	}
	const accepted = readAcceptedTeamInvoice({
		...order,
		priceLock: {
			...catalog,
			currency: 'usd',
			unitAmount: price.unitAmount,
			amount: price.amount,
			amountOff: price.discount.amountOff,
			policy: price.policy,
			source: price.source,
			saleCouponId: sale.couponId,
			saleExpiresAt: sale.expiresAt,
		},
	})
	return accepted
		? { kind: 'accepted', order: accepted }
		: { kind: 'rejected', reason: 'invalid-lock-snapshot' }
}
