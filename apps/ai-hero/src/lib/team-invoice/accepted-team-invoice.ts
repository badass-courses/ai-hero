import { AI_CODING_CRASH_COURSE_PRODUCT_ID } from '@/lib/crash-course-purchaser-tag'
import { z } from 'zod'

import { teamInvoiceSchema, type TeamInvoiceRequest } from './schema'
import type { TeamPrice } from './team-price-source'

// Midnight Pacific ending Dec 21. The instant itself is outside the sale.
export const YEAR_END_TEAM_SALE_CLOSE = Date.parse('2026-12-22T08:00:00Z')
// Keep accepted orders through Dec 31 Pacific plus a two-week support buffer.
export const ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL = Date.parse(
	'2027-01-15T08:00:00Z',
)
const SALE_UNIT_AMOUNT = 14_900

const acceptedTeamInvoiceSchema = z
	.object({
		request: teamInvoiceSchema,
		location: z.string().optional(),
		startedAt: z.iso.datetime(),
		priceLock: z.object({
			currency: z.literal('usd'),
			unitAmount: z.literal(SALE_UNIT_AMOUNT),
			amount: z.number().int().positive(),
			policy: z.literal('app-sale:fixed'),
			source: z.literal('app-bulk'),
		}),
	})
	.refine(
		(order) =>
			canLockYearEndTeamPrice(
				order.request.productId,
				new Date(order.startedAt),
			) &&
			order.priceLock.amount ===
				order.priceLock.unitAmount * order.request.seats,
	)

export type AcceptedTeamInvoice = z.output<typeof acceptedTeamInvoiceSchema>

export function readAcceptedTeamInvoice(
	raw: unknown,
): AcceptedTeamInvoice | null {
	const parsed = acceptedTeamInvoiceSchema.safeParse(raw)
	return parsed.success ? parsed.data : null
}

export const isYearEndTeamProduct = (productId: string) =>
	productId === AI_CODING_CRASH_COURSE_PRODUCT_ID

export function canLockYearEndTeamPrice(productId: string, now: Date): boolean {
	return (
		isYearEndTeamProduct(productId) && now.getTime() < YEAR_END_TEAM_SALE_CLOSE
	)
}

export function isYearEndTeamSalePrice(price: TeamPrice): boolean {
	return (
		price.kind === 'priced' &&
		price.source === 'app-bulk' &&
		price.policy === 'app-sale:fixed' &&
		price.unitAmount === SALE_UNIT_AMOUNT
	)
}

/** Only the active $149 fixed sale qualifies, not a ladder or list price. */
export function acceptYearEndTeamInvoice(input: {
	request: TeamInvoiceRequest
	location?: string
	startedAt: string
	price: TeamPrice
}): AcceptedTeamInvoice | null {
	const { price, ...order } = input
	return price.kind === 'priced'
		? readAcceptedTeamInvoice({
				...order,
				priceLock: {
					currency: 'usd',
					unitAmount: price.unitAmount,
					amount: price.amount,
					policy: price.policy,
					source: price.source,
				},
			})
		: null
}
