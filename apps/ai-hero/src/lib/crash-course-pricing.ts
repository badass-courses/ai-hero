import 'server-only'

import { unstable_rethrow } from 'next/navigation'
import { courseBuilderAdapter } from '@/db'
import { log } from '@/server/logger'

import {
	CRASH_COURSE_PRODUCT_ID,
	getCrashCourseOfferCopy,
} from '@/app/boss/[resourceSlug]/components/crash-course-offer'

/**
 * The Crash Course's active default coupon and catalog product, read fresh.
 * Bypasses the shared coupon cache so activation and expiry are visible on
 * the next request. Any failure leaves the price unverified: `[null, null]`,
 * and pages fall back to wording without a price.
 */
export async function readCrashCoursePricing(logEvent: string) {
	try {
		const [result, product] = await Promise.all([
			courseBuilderAdapter.getDefaultCoupon([CRASH_COURSE_PRODUCT_ID]),
			courseBuilderAdapter.getProduct(CRASH_COURSE_PRODUCT_ID, false),
		])
		// A missing or unparseable product leaves the price unverified.
		if (!product) return [null, null] as const

		const coupon = result?.defaultCoupon
		// The adapter query includes equality at expiry. Checkout's close is exclusive.
		const activeCoupon =
			coupon?.status === 1 &&
			(!coupon.expires || new Date(coupon.expires).getTime() > Date.now())
				? coupon
				: null
		return [activeCoupon, product] as const
	} catch (error) {
		unstable_rethrow(error)
		try {
			await log.warn(logEvent)
		} catch {
			// Logging must not put the page back on the failure path.
		}
		return [null, null] as const
	}
}

/** The sale facts a page may print, or null when they are not verified. */
export async function readCrashCourseOffer(logEvent: string) {
	const [coupon, product] = await readCrashCoursePricing(logEvent)
	if (!product) return null
	return getCrashCourseOfferCopy({
		coupon,
		listPriceUsd: product.price?.unitAmount,
	})
}
