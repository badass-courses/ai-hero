export const DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT =
	'commerce/default-coupon.expiry-scheduled'

export type DefaultCouponExpiryScheduled = {
	name: typeof DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT
	data: {
		couponId: string
		/** ISO-8601 expiry timestamp, or null when expiry is cleared. */
		expiresAt: string | null
	}
}
