// Pure pricing-display and seat-count decisions. Client-safe: no server code.

import { PRODUCT, ROW_PREFIX, TEMPLATE } from './coupon-batches/namespace'
import { regionalAllowedForQuantity } from './purchase-guardrails'

/** Everything the regional-pricing offer is gated on, desktop and mobile alike. */
export type RegionalOfferInput = {
	allowPurchase: boolean
	isPPPEnabled: boolean
	/** A regional coupon is quoted, applied, or pending re-quote. */
	hasRegionalCoupon: boolean
	isPreviouslyPurchased: boolean
	isDowngrade: boolean
	isTeamPurchaseActive: boolean
}

/**
 * One decision for the desktop buy box and the mobile bar note. Regional
 * pricing is a single-seat offer for someone who can still buy.
 */
export function showRegionalOffer(input: RegionalOfferInput): boolean {
	return (
		input.allowPurchase &&
		input.isPPPEnabled &&
		input.hasRegionalCoupon &&
		!input.isPreviouslyPurchased &&
		!input.isDowngrade &&
		!input.isTeamPurchaseActive
	)
}

export const REGIONAL_SINGLE_SEAT_COPY =
	'Regional pricing applies to single-seat purchases.'

/**
 * Whether the regional toggle is offered at this quantity. Shares its
 * quantity rule with the checkout guard (`regionalAllowedForQuantity`).
 */
export function showRegionalToggle(input: {
	quantity: number
	regionalOfferAvailable: boolean
}): boolean {
	return (
		input.regionalOfferAvailable &&
		Number.isInteger(input.quantity) &&
		input.quantity > 0 &&
		regionalAllowedForQuantity(input.quantity)
	)
}

/**
 * A regional (PPP) coupon must not follow the buyer to a team quantity.
 * Only a regional coupon is cleared; any other merchant coupon stays.
 */
export function clearRegionalSelection(input: {
	quantity: number
	activeCouponType: string | null | undefined
}): boolean {
	return (
		!regionalAllowedForQuantity(input.quantity) &&
		input.activeCouponType === 'ppp'
	)
}

/** The offer exists, but not at this quantity: show the reason instead. */
export function showRegionalReason(input: {
	quantity: number
	regionalOfferExists: boolean
}): boolean {
	return (
		input.regionalOfferExists && !regionalAllowedForQuantity(input.quantity)
	)
}

/**
 * Whether the viewer's coupon opens the buy box outside the enrollment window
 * and past the seat limit. Checkout asks the same of the stored coupon, so a
 * page must not offer what checkout would refuse.
 */
export function couponOpensSale(
	coupon:
		| {
				restrictedToProductId?: string | null
				status?: number
				expires?: Date | string | null
				maxUses?: number
				usedCount?: number
				fields?: Record<string, unknown> | null
		  }
		| null
		| undefined,
	productId: string | undefined,
	now = new Date(),
): boolean {
	if (coupon?.fields?.bypassSoldOut !== true) return false
	const { restrictedToProductId, status = 1, expires } = coupon
	const { maxUses = -1, usedCount = 0 } = coupon
	return (
		(!restrictedToProductId || restrictedToProductId === productId) &&
		status === 1 &&
		(!expires || new Date(expires) > now) &&
		(maxUses === -1 || usedCount < maxUses)
	)
}

/** The inline buy button's label: a sold-out product never says "Buy Now". */
export function inlineBuyLabel(input: { isSoldOut: boolean }) {
	return input.isSoldOut ? 'Sold Out' : 'Buy Now'
}

/**
 * Resolves the coupon id `Pricing.Root` sends to `/api/coursebuilder/prices-formatted`.
 * Prefers an explicit `couponIdFromCoupon`, otherwise falls back to a validated
 * `couponFromCode.id`.
 */
export function resolveCouponIdForPricing(input: {
	couponIdFromCoupon?: string | null
	couponFromCode?: { id?: string | null; isValid?: boolean } | null
	validCoupon?: boolean
}): string | undefined {
	const couponFromCodeValid =
		input.validCoupon ?? Boolean(input.couponFromCode?.isValid)
	return (
		input.couponIdFromCoupon ||
		(couponFromCodeValid ? (input.couponFromCode?.id ?? undefined) : undefined)
	)
}

export type PricingLoaderCouponInput = {
	couponIdFromCoupon?: string | null
	couponFromCode?: {
		id?: string | null
		isValid?: boolean
		merchantCoupon?: { id?: string | null } | null
	} | null
	defaultCoupon?: {
		id: string
		merchantCouponId?: string | null
	} | null
	lookupCouponById: (couponId: string) => Promise<{
		id: string
		merchantCoupon?: { id?: string | null } | null
		expires?: Date | string | null
		maxUses?: number | null
		usedCount?: number | null
	} | null>
	now?: Date
}

export type PricingLoaderCouponSource = 'comp' | 'code' | 'default' | 'none'

export type ResolvedPricingLoaderCoupon = {
	merchantCouponId: string | undefined
	usedCouponId: string | undefined
	source: PricingLoaderCouponSource
}

function isLookupCouponValid(
	coupon: {
		expires?: Date | string | null
		maxUses?: number | null
		usedCount?: number | null
	},
	now: Date,
): boolean {
	if (coupon.expires && new Date(coupon.expires).getTime() <= now.getTime()) {
		return false
	}
	if (
		typeof coupon.maxUses === 'number' &&
		coupon.maxUses > 0 &&
		typeof coupon.usedCount === 'number' &&
		coupon.usedCount >= coupon.maxUses
	) {
		return false
	}
	return true
}

/**
 * Server sibling to {@link resolveCouponIdForPricing} for seeding
 * `getPricingData` (`PricingInline` and initial `pricingDataLoader`).
 *
 * Precedence:
 * 1. `couponIdFromCoupon` (via `lookupCouponById`, e.g. comp/coupon id or validated `?code`)
 * 2. else a valid `couponFromCode` (`isValid === true`) with a `merchantCoupon.id`
 * 3. else the active `defaultCoupon`
 *
 * When a code or comp coupon is invalid or has no `merchantCoupon`, falls back
 * to the default coupon (or no coupon if none), matching
 * `@coursebuilder/server`'s `prices-formatted` handler (`getActiveMerchantCoupon`).
 */
export async function resolvePricingLoaderCoupon(
	input: PricingLoaderCouponInput,
): Promise<ResolvedPricingLoaderCoupon> {
	const now = input.now ?? new Date()
	const explicitCouponId = resolveCouponIdForPricing({
		couponIdFromCoupon: input.couponIdFromCoupon,
		couponFromCode: input.couponFromCode,
	})

	if (explicitCouponId) {
		if (input.couponIdFromCoupon) {
			const rejectedByProps =
				input.couponFromCode?.id === input.couponIdFromCoupon &&
				input.couponFromCode.isValid === false
			if (!rejectedByProps) {
				const coupon = await input.lookupCouponById(input.couponIdFromCoupon)
				if (coupon?.merchantCoupon?.id && isLookupCouponValid(coupon, now)) {
					const fromValidatedCode =
						Boolean(input.couponFromCode?.isValid) &&
						input.couponFromCode?.id === input.couponIdFromCoupon
					return {
						merchantCouponId: coupon.merchantCoupon.id,
						usedCouponId: coupon.id,
						source: fromValidatedCode ? 'code' : 'comp',
					}
				}
			}
		} else if (
			input.couponFromCode?.isValid &&
			input.couponFromCode.merchantCoupon?.id
		) {
			return {
				merchantCouponId: input.couponFromCode.merchantCoupon.id,
				usedCouponId: explicitCouponId,
				source: 'code',
			}
		}
	}

	if (input.defaultCoupon?.merchantCouponId) {
		return {
			merchantCouponId: input.defaultCoupon.merchantCouponId,
			usedCouponId: input.defaultCoupon.id,
			source: 'default',
		}
	}

	return {
		merchantCouponId: undefined,
		usedCouponId: undefined,
		source: 'none',
	}
}

/**
 * Single view-layer gate driven by `loadCohortPageData`'s resolved loader coupon.
 *
 * - `'comp'` or `'code'`: disarms default-coupon expiry islands and forwards the
 *   resolved explicit coupon id so client surfaces request the same coupon.
 * - `'default'`: arms default-coupon expiry islands and clears any rejected
 *   explicit coupon props so clients never send a rejected coupon id or suppress
 *   the expiry flip.
 * - `'none'`: disarms default-coupon expiry islands and clears any rejected
 *   explicit coupon props.
 */
export function resolveCohortViewCouponGate(input: {
	resolvedLoaderCoupon?: Pick<
		ResolvedPricingLoaderCoupon,
		'usedCouponId' | 'source'
	> | null
	defaultCouponExpiresIso: string | null
}): {
	activeDefaultCouponExpiresIso: string | null
	clientCouponId: string | undefined
	clearExplicitCouponProps: boolean
} {
	const source = input.resolvedLoaderCoupon?.source ?? 'none'
	if (source === 'comp' || source === 'code') {
		return {
			activeDefaultCouponExpiresIso: null,
			clientCouponId: input.resolvedLoaderCoupon?.usedCouponId,
			clearExplicitCouponProps: false,
		}
	}
	return {
		activeDefaultCouponExpiresIso:
			source === 'default' ? input.defaultCouponExpiresIso : null,
		clientCouponId: undefined,
		clearExplicitCouponProps: true,
	}
}

/** A purchase row, reduced to what the seat count reads. */
export type SeatRow = {
	status: string | null | undefined
	/** Set when the purchase created (or topped up) a bulk coupon. */
	bulkCouponId?: string | null
	/** The bulk coupon's `maxUses`: the seats bought on that coupon so far. */
	bulkCouponMaxUses?: number | null
	/** Set when the purchase is a redeemed team seat of someone's bulk coupon. */
	redeemedBulkCouponId?: string | null
	couponId?: string | null
	totalAmount?: string | number | null
	merchantChargeId?: string | null
	/** The persisted coupon joined by couponId, not fields on the purchase. */
	coupon?: {
		id: string
		restrictedToProductId: string | null
		merchantCouponId: string | null
		fields: { couponBatchTemplate?: string } | null
	} | null
}

/** Statuses that hold a seat. Refunded and every other status free it. */
export const SEAT_HOLDING_STATUSES = ['Valid', 'Restricted'] as const

const holdsSeat = (status: string | null | undefined) =>
	(SEAT_HOLDING_STATUSES as readonly string[]).includes(status ?? '')

/**
 * Seats taken by a product's purchases, the spec the SQL in
 * `seats-taken-query.ts` must match.
 *
 * - Only Valid and Restricted rows hold a seat.
 * - A bulk coupon counts once, as its `maxUses` (at least one), however many
 *   holding purchases point at it: adding seats raises `maxUses` on the same
 *   coupon and adds another purchase row.
 * - A redeemed team seat is inside its bulk coupon's `maxUses`, so it counts
 *   0 while a holding bulk purchase owns that coupon. If the bulk purchase is
 *   refunded, the redeemer still holds a seat and counts 1.
 * - Any other holding purchase counts 1.
 */
export function seatsTaken(
	rows: readonly SeatRow[],
	{ excludeC5Comps = false }: { excludeC5Comps?: boolean } = {},
): number {
	const bulkCoupons = new Map<string, number>()
	for (const row of rows) {
		if (!holdsSeat(row.status) || !row.bulkCouponId) continue
		const seats = row.bulkCouponMaxUses
		bulkCoupons.set(
			row.bulkCouponId,
			Math.max(
				bulkCoupons.get(row.bulkCouponId) ?? 0,
				typeof seats === 'number' && seats > 0 ? seats : 1,
			),
		)
	}
	let taken = 0
	for (const seats of bulkCoupons.values()) taken += seats
	for (const row of rows) {
		if (!holdsSeat(row.status) || row.bulkCouponId) continue
		if (row.redeemedBulkCouponId && bulkCoupons.has(row.redeemedBulkCouponId))
			continue
		const coupon = row.coupon
		if (
			excludeC5Comps &&
			row.bulkCouponId == null &&
			row.redeemedBulkCouponId == null &&
			row.merchantChargeId == null &&
			row.totalAmount != null &&
			Number(row.totalAmount) === 0 &&
			coupon?.id === row.couponId &&
			coupon?.id.startsWith(ROW_PREFIX) &&
			coupon.restrictedToProductId === PRODUCT &&
			coupon.merchantCouponId === null &&
			coupon.fields?.couponBatchTemplate === TEMPLATE
		)
			continue
		taken += 1
	}
	return taken
}
