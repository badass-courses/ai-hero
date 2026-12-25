import { isPrivateCompReference } from '@/lib/coupon-batches/namespace'
import { isEvergreenCouponId } from '@/lib/subscriber-marketing/evergreen-offer-notice'
import { customAlphabet } from 'nanoid'

// The one place the app makes a coupon id: 16 random characters.
const random = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 16)

export const newCouponId = () => `coupon_${random()}`

const LONG_RANDOM = [
	/^coupon_[0-9a-z]{16}$/, // newCouponId
	/^coupon_[0-9a-f]{24}$/, // support-made, coupon-mint.ts
	/^(early_)?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, // team seats
	// Company orders: 14 characters from randomBytes, at least 69 bits.
	/^[a-z]{3,4}_[0-9a-z]{14}$/,
]

/**
 * Codes the app makes long and random, told apart by shape alone. Private free
 * codes and their stand-ins have reserved prefixes, so a short one can't exist.
 */
export const isLongRandomCode = (code: string) =>
	isPrivateCompReference(code) ||
	isEvergreenCouponId(code) ||
	LONG_RANDOM.some((shape) => shape.test(code))
