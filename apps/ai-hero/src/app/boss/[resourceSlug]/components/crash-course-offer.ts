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

	return {
		// If any other coupon is shown in the letter, leave its price to the letter.
		standardPrice:
			!coupon && listPriceCents !== null
				? formatPrice(listPriceCents / 100)
				: null,
		sale: active
			? {
					price: formatPrice(offer.teamPriceUsd),
					checkoutBy: `${format(lastCheckoutInstant, 'h:mmaaa')} PT on ${format(lastCheckoutInstant, 'MMMM d')}`,
				}
			: null,
	}
}
