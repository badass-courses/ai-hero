import { C5_PRODUCT_ID } from '@/lib/c5-pricing/products'
import { AI_CODING_CRASH_COURSE_PRODUCT_ID } from '@/lib/crash-course-purchaser-tag'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

import type { TeamInvoiceDeps, TeamInvoiceProduct } from './create-team-invoice'
import { teamSaleState } from './sale-state'
import { TEAM_INVOICE_MAX_SEATS, teamInvoiceSchema } from './schema'
import { publicTeamPrice } from './team-price-source'

/** The ordinary public team ladder has no scheduled expiry. */
const STANDARD_QUOTE_VALIDITY_MS = 7 * 24 * 60 * 60 * 1000

export type TeamQuote = {
	reference: string
	companyName: string
	product: QuoteCourse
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
	| { kind: 'invalid'; message: string; product?: QuoteCourse }
	| {
			kind: 'contact-us' | 'unavailable' | 'rate-limited'
			product?: QuoteCourse
	  }

export type TeamQuoteProduct = Pick<
	TeamInvoiceProduct,
	'product' | 'purchaseCount' | 'heldSeats' | 'listUnitAmount'
>

export type TeamQuoteDeps = Pick<
	TeamInvoiceDeps,
	'now' | 'priceSource' | 'invoicingEnabled'
> & {
	loadProduct: (productId: string) => Promise<TeamQuoteProduct | null>
	rateLimitIp: (ip: string) => Promise<boolean>
}

const quoteCourse = z.object({
	product: z
		.enum(['crash-course', 'software-factories'])
		.default('crash-course'),
})
type QuoteCourse = z.infer<typeof quoteCourse>['product']

const teamQuoteInput = teamInvoiceSchema.pick({
	companyName: true,
	seats: true,
})

const largeTeam = z.object({
	seats: z.coerce.number().int().gt(TEAM_INVOICE_MAX_SEATS),
})

/** A public estimate, not an order. It has no buyer, writes or redeemable ID. */
export async function createTeamQuote(
	input: unknown,
	context: { ip: string },
	deps: TeamQuoteDeps,
): Promise<TeamQuoteResult> {
	const course = quoteCourse.safeParse(input)
	if (!course.success) return { kind: 'invalid', message: 'Choose a course.' }
	const selected = course.data.product
	if (largeTeam.safeParse(input).success)
		return { kind: 'contact-us', product: selected }
	const parsed = teamQuoteInput.safeParse(input)
	if (!parsed.success) {
		return {
			kind: 'invalid',
			product: selected,
			message:
				parsed.error.issues[0]?.message ??
				'Check the company name and seat count.',
		}
	}
	const { companyName, seats } = parsed.data
	const factories = selected === 'software-factories'
	const productId = factories
		? C5_PRODUCT_ID
		: AI_CODING_CRASH_COURSE_PRODUCT_ID
	const unavailable = { kind: 'unavailable', product: selected } as const
	if (!deps.invoicingEnabled(productId)) return unavailable
	if (!(await deps.rateLimitIp(context.ip)))
		return { kind: 'rate-limited', product: selected }
	const now = deps.now()
	const product = await deps.loadProduct(productId)
	if (
		product?.product.id !== productId ||
		!teamSaleState(product.product, {
			now,
			purchaseCount: product.purchaseCount + product.heldSeats,
			seats,
		}).onSale
	)
		return unavailable

	const priceAt = (at: Date) =>
		publicTeamPrice(deps.priceSource(productId), {
			productId,
			quantity: seats,
			listUnitAmount: product.listUnitAmount,
			at,
		})
	const saleClose = (price: Awaited<ReturnType<typeof priceAt>>) =>
		!factories && price.kind === 'priced' && price.fixedSale?.expiresAt
			? Date.parse(price.fixedSale.expiresAt)
			: null
	let price = await priceAt(now)
	let issuedAt = deps.now()
	const firstClose = saleClose(price)
	if (firstClose !== null && issuedAt.getTime() >= firstClose) {
		// A request straddled expiry. Ask for the current price, not yesterday's.
		price = await priceAt(issuedAt)
		issuedAt = deps.now()
	}
	if (
		price.kind !== 'priced' ||
		(factories && price.source !== 'engine') ||
		!Number.isSafeInteger(price.amount) ||
		price.amount <= 0 ||
		price.amount !== price.unitAmount * seats
	)
		return unavailable

	const close = saleClose(price)
	if (price.policy === 'app-sale:fixed' && close === null) return unavailable
	if (close !== null && issuedAt.getTime() >= close) return unavailable
	const validThrough = new Date(
		close === null
			? issuedAt.getTime() + STANDARD_QUOTE_VALIDITY_MS
			: close - 1,
	)
	return {
		kind: 'quoted',
		quote: {
			reference: `AIH-${randomUUID().toUpperCase()}`,
			companyName,
			product: selected,
			productName: factories
				? 'Software Factories for Real Engineers'
				: 'AI Coding Crash Course',
			seats,
			currency: 'usd',
			unitAmount: price.unitAmount,
			total: price.amount,
			issuedAt,
			validThrough,
		},
	}
}
