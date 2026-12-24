import 'server-only'

import { courseBuilderAdapter } from '@/db'
import { AUTHORITATIVE_PRODUCT_IDS } from '@/lib/c5-pricing/products'
import { productEnrollmentPhase } from '@/lib/enrollment-window'
import {
	authorizeExclusiveCouponSelection,
	couponIsActive,
	couponPermitsProduct,
	type ExclusiveCouponAuthorizationAdapter,
} from '@/lib/exclusive-coupon-authorization'
import type { getSaleProduct } from '@/lib/product-sale'
import {
	ENROLLMENT_CLOSED_PATH,
	ENROLLMENT_NOT_OPEN_PATH,
	NOT_ENOUGH_SEATS_PATH,
	SOLD_OUT_PATH,
} from '@/lib/purchase-guardrails'
import { getSeatsTaken, seatsLeft } from '@/lib/seats-taken-query'
import { log } from '@/server/logger'

type CheckoutSelection = {
	productId: string
	quantity: number
	verifiedUserId?: string
	/** The merchant coupon and site coupon the checkout names. Never trusted. */
	couponId?: string | null
	usedCouponId?: string | null
	now?: Date
}

/** Seats left, or null when the product has no limit or the count failed. */
async function remainingSeats(
	productId: string,
	limit: number | null | undefined,
) {
	if (limit === null || limit === undefined || limit < 0) return null
	try {
		return seatsLeft(limit, await getSeatsTaken(productId))
	} catch (error) {
		// A failed count must not stop sales.
		await log
			.error('checkout.seat_count_failed', {
				productId,
				error: error instanceof Error ? error.message : String(error),
			})
			.catch(() => undefined)
		return null
	}
}

/**
 * Whether this checkout uses a coupon that may buy outside the window and past
 * the seat limit, as it does on the pages. The stored coupon decides, once
 * coupon authorization accepts it for this buyer, product and quantity.
 */
async function hasBypassCoupon({
	productId,
	quantity,
	verifiedUserId,
	couponId,
	usedCouponId,
	now,
}: CheckoutSelection & { now: Date }) {
	if (!usedCouponId) return false
	const adapter: ExclusiveCouponAuthorizationAdapter = courseBuilderAdapter
	const decision = await authorizeExclusiveCouponSelection({
		adapter,
		verifiedUserId,
		productId,
		quantity,
		requestedMerchantCouponId: couponId ?? undefined,
		requestedSiteCouponId: usedCouponId,
		now,
	})
	if (!decision.authorized) return false
	const coupon = await (
		adapter.getCouponForDisplay ?? adapter.getCoupon
	).call(adapter, decision.entitlementCouponId ?? usedCouponId)
	return (
		coupon?.fields?.bypassSoldOut === true &&
		couponIsActive(coupon, now) &&
		couponPermitsProduct(coupon, productId)
	)
}

/**
 * Where to send a buyer whose checkout must not start because enrollment is
 * closed, has not opened, or has too few seats left. Null lets it through.
 *
 * Every path that creates a Stripe checkout session asks this first. Invoices,
 * comps and seat claims do not go through checkout, so they never do.
 *
 * The authoritative-price hook owns the dates of the products it prices,
 * including gift early access, so only seats are checked for those.
 */
export async function checkoutEnrollmentRefusal({
	product,
	now = new Date(),
	...selection
}: CheckoutSelection & {
	product: Pick<
		NonNullable<Awaited<ReturnType<typeof getSaleProduct>>>,
		'type' | 'fields' | 'quantityAvailable'
	>
}): Promise<string | null> {
	const phase = AUTHORITATIVE_PRODUCT_IDS.has(selection.productId)
		? 'open'
		: productEnrollmentPhase(product, now)
	let refusal: string | null = null
	if (phase === 'closed') refusal = ENROLLMENT_CLOSED_PATH
	else if (phase === 'before-open') refusal = ENROLLMENT_NOT_OPEN_PATH
	else {
		const left = await remainingSeats(
			selection.productId,
			product.quantityAvailable,
		)
		if (left !== null && left < Math.max(1, selection.quantity))
			refusal = left === 0 ? SOLD_OUT_PATH : NOT_ENOUGH_SEATS_PATH
	}
	if (!refusal) return null
	return (await hasBypassCoupon({ ...selection, now })) ? null : refusal
}
