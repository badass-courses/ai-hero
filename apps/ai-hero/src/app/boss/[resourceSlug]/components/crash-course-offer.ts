import { formatInTimeZone } from 'date-fns-tz'

export const CRASH_COURSE_SLUG = 'ai-coding-crash-course'

const offer = {
	productId: 'product-ma254',
	endsAt: '2026-12-22T08:00:00Z',
	timeZone: 'America/Los_Angeles',
	amountOffCents: 15000,
	teamPriceUsd: 149,
}

export const CRASH_COURSE_PRODUCT_ID = offer.productId

export type DefaultCoupon = {
	restrictedToProductId?: string | null
	default: boolean
	status: number
	maxUses: number
	amountDiscount?: number | null
	percentageDiscount: number | null
	expires: Date | string | null
}

export function isCampaignCoupon(coupon: DefaultCoupon | null) {
	// Production stores the last eligible millisecond. Some adapters use
	// the exclusive close instead. Both describe the same Pacific deadline.
	const close = Date.parse(offer.endsAt)
	const expires = coupon?.expires ? new Date(coupon.expires).getTime() : NaN
	return Boolean(
		coupon?.expires &&
		coupon.restrictedToProductId === offer.productId &&
		coupon.default &&
		coupon.status === 1 &&
		coupon.maxUses === -1 &&
		coupon.amountDiscount === offer.amountOffCents &&
		// The DB row has NULL; couponSchema coerces it to numeric zero.
		(coupon.percentageDiscount === null || coupon.percentageDiscount === 0) &&
		(expires === close - 1 || expires === close),
	)
}

export function getCrashCourseOfferCopy({
	coupon,
	listPriceUsd,
}: {
	coupon: DefaultCoupon | null
	listPriceUsd?: number | string
}) {
	const amount = Number(listPriceUsd)
	const listPriceCents =
		Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null
	const endsAt = new Date(offer.endsAt)
	// Midnight is exclusive. Use the last instant in the window for display.
	const lastCheckoutInstant = new Date(endsAt.getTime() - 1)
	const matches = isCampaignCoupon(coupon)
	const active =
		matches &&
		listPriceCents !== null &&
		listPriceCents - offer.amountOffCents === offer.teamPriceUsd * 100

	const format = (at: Date, pattern: string) =>
		formatInTimeZone(at, offer.timeZone, pattern)
	const formatPrice = (usd: number) =>
		new Intl.NumberFormat('en-US', {
			style: 'currency',
			currency: 'USD',
			minimumFractionDigits: Number.isInteger(usd) ? 0 : 2,
			maximumFractionDigits: 2,
		}).format(usd)

	const listPrice =
		listPriceCents !== null ? formatPrice(listPriceCents / 100) : null

	return {
		// If any other coupon is shown in the letter, leave its price to the letter.
		standardPrice: !coupon ? listPrice : null,
		/** The catalog price, whatever coupon is showing. */
		listPrice,
		sale:
			active && listPrice
				? {
						price: formatPrice(offer.teamPriceUsd),
						listPrice,
						checkoutBy: `${format(lastCheckoutInstant, 'h:mmaaa')} PT on ${format(lastCheckoutInstant, 'MMMM d')}`,
						/** "December 21 at 11:59 pm Pacific", for a letter a manager reads. */
						letterDeadline: `${format(lastCheckoutInstant, 'MMMM d')} at ${format(lastCheckoutInstant, 'h:mm aaa')} Pacific`,
						/** The last day of the sale, e.g. "December 21". */
						lastDay: format(lastCheckoutInstant, 'MMMM d'),
						fiveSeats: formatPrice(offer.teamPriceUsd * 5),
						/** Checkout's exclusive close, for clients that outlive the render. */
						endsAt: endsAt.toISOString(),
					}
				: null,
	}
}

export type CrashCourseOfferCopy = ReturnType<typeof getCrashCourseOfferCopy>

export const CRASH_COURSE_URL = `https://www.aihero.dev/workshops/${CRASH_COURSE_SLUG}`

/** One paragraph of a copyable letter. Only the closing link carries a URL. */
export type LetterBlock =
	| { kind: 'text'; text: string }
	| { kind: 'link'; label: string; href: string }

const SOLO_PITCH =
	'It’s self-paced. I’ll use it to break our next feature into small tasks and review the agent’s changes against acceptance criteria. I can share the workflow with the team afterward.'

/**
 * The one-seat request a developer forwards to their manager. The sale
 * version names the price and deadline. The standard version is what a stale
 * tab falls back to once the sale closes.
 */
export function crashCourseSoloLetter(offer: CrashCourseOfferCopy): {
	sale: LetterBlock[] | null
	standard: LetterBlock[]
} {
	const link: LetterBlock = {
		kind: 'link',
		label: 'Course details',
		href: CRASH_COURSE_URL,
	}
	const ask = (amount: string | null) =>
		amount
			? `Could I use ${amount} of my training budget for Matt Pocock’s AI Coding Crash Course?`
			: 'Could I use some of my training budget for Matt Pocock’s AI Coding Crash Course?'
	const { sale, listPrice, standardPrice } = offer
	// After the sale the list price returns. Under any other coupon the letter
	// names no amount rather than one checkout would not charge.
	const standardAmount = sale ? listPrice : standardPrice

	return {
		sale: sale
			? [
					{ kind: 'text', text: `${ask(sale.price)} ${SOLO_PITCH}` },
					{
						kind: 'text',
						text: `The standard price is ${sale.listPrice}. To get the ${sale.price} US price, I need to start checkout by ${sale.letterDeadline}. I can download a company invoice after paying by card.`,
					},
					link,
				]
			: null,
		standard: [
			{ kind: 'text', text: `${ask(standardAmount)} ${SOLO_PITCH}` },
			{
				kind: 'text',
				text: 'I can pay by card and download a company invoice afterward.',
			},
			link,
		],
	}
}

const escapeHtml = (value: string) =>
	value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')

/** Plain text spells out the URL so it survives any paste target. */
export function letterPlainText(blocks: LetterBlock[]) {
	return blocks
		.map((block) =>
			block.kind === 'text' ? block.text : `${block.label}: ${block.href}`,
		)
		.join('\n\n')
}

/** Rich text for mail clients and docs that accept an HTML paste. */
export function letterHtml(blocks: LetterBlock[]) {
	return blocks
		.map((block) =>
			block.kind === 'text'
				? `<p>${escapeHtml(block.text)}</p>`
				: `<p>${escapeHtml(block.label)}: <a href="${escapeHtml(block.href)}">${escapeHtml(block.href)}</a></p>`,
		)
		.join('')
}
