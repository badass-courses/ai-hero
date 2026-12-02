import { AI_CODING_CRASH_COURSE_PRODUCT_ID } from '@/lib/crash-course-purchaser-tag'
import { randomUUID } from 'node:crypto'

import {
	YEAR_END_TEAM_SALE_CLOSE,
	isYearEndTeamSalePrice,
} from './accepted-team-invoice'
import type { TeamInvoiceDeps } from './create-team-invoice'
import { teamSaleState } from './sale-state'
import { teamInvoiceSchema } from './schema'
import { publicTeamPrice } from './team-price-source'

/** The ordinary public team ladder has no scheduled expiry. */
const STANDARD_QUOTE_VALIDITY_MS = 7 * 24 * 60 * 60 * 1000

export type TeamQuote = {
	reference: string
	companyName: string
	productName: string
	seats: number
	currency: 'usd'
	unitAmount: number
	total: number
	issuedAt: Date
	validThrough: Date
}

export type TeamQuoteResult =
	| { kind: 'quoted'; quote: TeamQuote }
	| { kind: 'invalid'; message: string }
	| { kind: 'unavailable' }

type TeamQuoteDeps = Pick<
	TeamInvoiceDeps,
	'now' | 'loadProduct' | 'priceSource'
>

const teamQuoteInput = teamInvoiceSchema.pick({
	companyName: true,
	seats: true,
})

/** A public estimate, not an order. It has no buyer, writes or redeemable ID. */
export async function createTeamQuote(
	input: unknown,
	deps: TeamQuoteDeps,
): Promise<TeamQuoteResult> {
	const parsed = teamQuoteInput.safeParse(input)
	if (!parsed.success) {
		return {
			kind: 'invalid',
			message:
				parsed.error.issues[0]?.message ??
				'Check the company name and seat count.',
		}
	}
	const { companyName, seats } = parsed.data
	const productId = AI_CODING_CRASH_COURSE_PRODUCT_ID
	const now = deps.now()
	const product = await deps.loadProduct(productId)
	if (
		!product ||
		!teamSaleState(product.product, {
			now,
			purchaseCount: product.purchaseCount + product.heldSeats,
			seats,
		}).onSale
	)
		return { kind: 'unavailable' }

	const price = await publicTeamPrice(deps.priceSource(productId), {
		productId,
		quantity: seats,
		listUnitAmount: product.listUnitAmount,
	})
	if (
		price.kind !== 'priced' ||
		!Number.isSafeInteger(price.amount) ||
		price.amount <= 0 ||
		price.amount !== price.unitAmount * seats
	)
		return { kind: 'unavailable' }

	const issuedAt = deps.now()
	const yearEnd = isYearEndTeamSalePrice(price)
	// Never print a sale quote already past its validity, even if a pricing
	// read began just before the sale closed.
	if (yearEnd && issuedAt.getTime() >= YEAR_END_TEAM_SALE_CLOSE)
		return { kind: 'unavailable' }
	const validThrough = new Date(
		yearEnd
			? YEAR_END_TEAM_SALE_CLOSE - 1
			: issuedAt.getTime() + STANDARD_QUOTE_VALIDITY_MS,
	)
	return {
		kind: 'quoted',
		quote: {
			reference: `AIH-${randomUUID().toUpperCase()}`,
			companyName,
			productName: product.product.name ?? 'AI Coding Crash Course',
			seats,
			currency: 'usd',
			unitAmount: price.unitAmount,
			total: price.amount,
			issuedAt,
			validThrough,
		},
	}
}
