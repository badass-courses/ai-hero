import { formatInTimeZone } from 'date-fns-tz'

export const CRASH_COURSE_SLUG = 'ai-coding-crash-course'

const offer = {
	productId: 'product-ma254',
	startsAt: '2026-12-07T08:00:00Z',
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
	return Boolean(
		coupon?.expires &&
		coupon.restrictedToProductId === offer.productId &&
		coupon.default &&
		coupon.status === 1 &&
		coupon.maxUses === -1 &&
		coupon.amountDiscount === offer.amountOffCents &&
		// The DB row has NULL; couponSchema coerces it to numeric zero.
		(coupon.percentageDiscount === null || coupon.percentageDiscount === 0) &&
		new Date(coupon.expires).getTime() === Date.parse(offer.endsAt),
	)
}

export function getCrashCourseOfferCopy({
	coupon,
	listPriceUsd,
	now,
}: {
	coupon: DefaultCoupon | null
	listPriceUsd?: number
	now: number
}) {
	const listPrice =
		listPriceUsd != null && Number.isFinite(listPriceUsd) && listPriceUsd > 0
			? listPriceUsd
			: null
	const startsAt = new Date(offer.startsAt)
	const endsAt = new Date(offer.endsAt)
	// Midnight is exclusive. Use the last instant in the window for display.
	const lastCheckoutInstant = new Date(endsAt.getTime() - 1)
	const matches = isCampaignCoupon(coupon)
	const priceMatches =
		listPrice !== null &&
		Math.round(listPrice * 100) - offer.amountOffCents ===
			offer.teamPriceUsd * 100
	const active =
		matches &&
		priceMatches &&
		now >= startsAt.getTime() &&
		now < endsAt.getTime()

	const format = (at: Date, pattern: string) =>
		formatInTimeZone(at, offer.timeZone, pattern)
	const prices = new Intl.NumberFormat('en-US', {
		style: 'currency',
		currency: 'USD',
		trailingZeroDisplay: 'stripIfInteger',
	})

	return {
		displayDeadline: matches ? lastCheckoutInstant : (coupon?.expires ?? null),
		// If any other coupon is shown in the letter, leave its price to the letter.
		standardPrice:
			!coupon && listPrice !== null ? prices.format(listPrice) : null,
		sale: active
			? {
					price: prices.format(offer.teamPriceUsd),
					firstDay: format(startsAt, 'EEEE, MMMM d'),
					lastDay: format(lastCheckoutInstant, 'EEEE, MMMM d'),
					checkoutBy: `${format(lastCheckoutInstant, 'h:mmaaa')} PT on ${format(lastCheckoutInstant, 'MMMM d')}`,
				}
			: null,
	}
}
