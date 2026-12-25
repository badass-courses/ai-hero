/** A link that gave a free place or a team seat, whose code is not active. */
export const isInactiveClaimLink = (
	coupon:
		| { status: number; percentageDiscount: number; default: boolean }
		| null
		| undefined,
) =>
	!!coupon &&
	coupon.status !== 1 &&
	coupon.percentageDiscount >= 1 &&
	!coupon.default
