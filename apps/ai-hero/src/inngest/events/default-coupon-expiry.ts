export const DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT =
	'commerce/default-coupon.expiry-scheduled'

export type DefaultCouponExpiryScheduled = {
	name: typeof DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT
	data: {
		couponId: string
		/**
		 * ISO-8601 expiry timestamp. Always set: the handler's CEL idempotency key
		 * concatenates it, and CEL can't concatenate null.
		 */
		expiresAt: string
	}
}
