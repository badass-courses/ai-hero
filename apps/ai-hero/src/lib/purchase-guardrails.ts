import { AUTHORITATIVE_PPP_OFFER_ID } from '@coursebuilder/commerce/authoritative-price'
import type { Purchase } from '@coursebuilder/core/schemas'

export const DUPLICATE_GUARDRAIL_PRODUCT_TYPES = [
	'cohort',
	'cohort-archive',
] as const

/** Returns true when this product type should block duplicate active purchases. */
export const requiresDuplicateActivePurchaseGuardrail = (
	productType?: string | null,
) => {
	return DUPLICATE_GUARDRAIL_PRODUCT_TYPES.includes(
		productType as (typeof DUPLICATE_GUARDRAIL_PRODUCT_TYPES)[number],
	)
}

/** Returns true when a user already has an active non-bulk purchase for the given product. */
export const hasActiveNonBulkPurchaseForProduct = (
	purchases: Array<Pick<Purchase, 'productId' | 'status' | 'bulkCouponId'>>,
	productId: string,
) => {
	return purchases.some((purchase) => {
		return (
			purchase.productId === productId &&
			['Valid', 'Restricted'].includes(purchase.status) &&
			!purchase.bulkCouponId
		)
	})
}

/** `reason` on /subscribe/error for a regional coupon on a team order. */
export const REGIONAL_TEAM_NOT_ALLOWED = 'regional-team-not-allowed'

export const REGIONAL_TEAM_NOT_ALLOWED_PATH = `/subscribe/error?reason=${REGIONAL_TEAM_NOT_ALLOWED}`

/** Where a refused single-seat duplicate goes, with the reason shown. */
export const ALREADY_OWN_PATH = '/invoices?already-own=1'

/** One destination for a quantity that is not a positive integer. */
export const INVALID_QUANTITY = 'invalid-quantity'

export const INVALID_QUANTITY_PATH = `/subscribe/error?reason=${INVALID_QUANTITY}`

export const COUPON_USED_UP_MESSAGE = 'This code has been used.'

/** `reason` on /subscribe/error for a checkout link that is missing or unusable. */
export const CHECKOUT_LINK_EXPIRED = 'invalid-expired'

export const CHECKOUT_LINK_EXPIRED_PATH = `/subscribe/error?reason=${CHECKOUT_LINK_EXPIRED}`

/** `reason` on /subscribe/error when checkout cannot start because of our setup. */
export const CHECKOUT_UNAVAILABLE = 'checkout-unavailable'

export const CHECKOUT_UNAVAILABLE_PATH = `/subscribe/error?reason=${CHECKOUT_UNAVAILABLE}`

/** `reason`s on /subscribe/error for a product that cannot be bought right now. */
export const ENROLLMENT_CLOSED = 'enrollment-closed'
export const ENROLLMENT_NOT_OPEN = 'enrollment-not-open'
export const SOLD_OUT = 'sold-out'
export const NOT_ENOUGH_SEATS = 'not-enough-seats'

export const ENROLLMENT_CLOSED_PATH = `/subscribe/error?reason=${ENROLLMENT_CLOSED}`
export const ENROLLMENT_NOT_OPEN_PATH = `/subscribe/error?reason=${ENROLLMENT_NOT_OPEN}`
export const SOLD_OUT_PATH = `/subscribe/error?reason=${SOLD_OUT}`
export const NOT_ENOUGH_SEATS_PATH = `/subscribe/error?reason=${NOT_ENOUGH_SEATS}`

/**
 * Where a buyer goes when the authoritative-price hook refused the enrollment
 * window. Takes the hook's decision kind, or Course Builder's failure code for
 * it. Null for anything else.
 */
export const authoritativeWindowRefusalPath = (
	kindOrCode: string | null | undefined,
) => {
	switch (kindOrCode?.replace(/^authoritative-price-/, '')) {
		case 'closed':
		case 'closing':
			return ENROLLMENT_CLOSED_PATH
		case 'not-open':
			return ENROLLMENT_NOT_OPEN_PATH
		default:
			return null
	}
}

/**
 * Regional (PPP) pricing is a single-seat offer. The one rule behind both the
 * checkout guard and the pricing widget's regional toggle, so the UI cannot
 * offer what checkout refuses.
 */
export const regionalAllowedForQuantity = (quantity: number): boolean =>
	quantity < 2

export type DuplicatePurchaseDecision =
	| 'allow'
	| 'already-own'
	| 'regional-team-not-allowed'

/**
 * The one decision for "may this buyer start this checkout?".
 * - Team orders (quantity >= 2) always pass the duplicate guard, so a seat
 *   holder, regional holders included, can buy team seats. A team order must
 *   never carry a regional (PPP) coupon.
 * - A single seat is blocked when the buyer already holds an active non-bulk
 *   purchase of a guarded product type.
 */
export const duplicatePurchaseGuard = ({
	productType,
	quantity,
	existing,
	regionalCouponApplied,
}: {
	productType?: string | null
	quantity: number
	existing: Array<{ status: string; bulk: boolean }>
	regionalCouponApplied: boolean
}): DuplicatePurchaseDecision => {
	if (!regionalAllowedForQuantity(quantity)) {
		return regionalCouponApplied ? 'regional-team-not-allowed' : 'allow'
	}
	if (!requiresDuplicateActivePurchaseGuardrail(productType)) return 'allow'
	const owns = existing.some(
		(purchase) =>
			['Valid', 'Restricted'].includes(purchase.status) && !purchase.bulk,
	)
	return owns ? 'already-own' : 'allow'
}

/**
 * Checkout quantity, strictly: a positive base-10 integer, or absent (one
 * seat, the same default Course Builder's coupon authorization uses). Anything
 * else (0, 2.5, 1e1, -1, NaN, " 2") is null and the caller refuses.
 */
export const parseCheckoutQuantity = (raw?: string | null): number | null => {
	if (raw === undefined || raw === null || raw === '') return 1
	if (!/^[1-9][0-9]*$/.test(raw)) return null
	const quantity = Number(raw)
	return Number.isSafeInteger(quantity) ? quantity : null
}

/**
 * Whether a checkout carries regional (PPP) pricing: the authoritative PPP
 * offer, a coupon whose type is `ppp`, or a PPP selection the coupon
 * authorization saw (`requestedPPP`). Used by verify-login and
 * protectCommerceRequest so the widget and the route agree.
 * `usedCouponId` is a site coupon and never regional.
 */
export const isRegionalCoupon = ({
	couponId,
	couponType,
	requestedPPP,
}: {
	couponId?: string | null
	couponType?: string | null
	requestedPPP?: boolean
}) =>
	couponId === AUTHORITATIVE_PPP_OFFER_ID ||
	couponType === 'ppp' ||
	requestedPPP === true
