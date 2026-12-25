type LinkCoupon = {
	status: number
	percentageDiscount: number
	default: boolean
}

const isClaimLink = <T extends LinkCoupon>(
	coupon: T | null | undefined,
): coupon is T => !!coupon && coupon.percentageDiscount >= 1 && !coupon.default

/** A link that gave a free place or a team seat, whose code is not active. */
export const isInactiveClaimLink = (coupon: LinkCoupon | null | undefined) =>
	isClaimLink(coupon) && coupon.status !== 1

/**
 * Why a link that gave a free place or a team seat has none to give now, or
 * null when it isn't such a link or still works. A limit of 0 or less is no limit.
 */
export function deadClaimLink(
	coupon:
		| (LinkCoupon & {
				maxUses: number
				usedCount: number
				isExpired?: boolean
		  })
		| null
		| undefined,
): 'inactive' | 'used' | 'full' | null {
	if (!isClaimLink(coupon)) return null
	if (isInactiveClaimLink(coupon)) return 'inactive'
	if (coupon.maxUses > 0 && coupon.usedCount >= coupon.maxUses)
		return coupon.maxUses === 1 ? 'used' : 'full'
	return coupon.isExpired ? 'inactive' : null
}
