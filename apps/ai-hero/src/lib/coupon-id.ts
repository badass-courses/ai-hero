import { customAlphabet } from 'nanoid'

// The one place the app makes a coupon id: 16 random characters.
const random = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 16)

export const newCouponId = () => `coupon_${random()}`
