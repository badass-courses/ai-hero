import { describe, expect, it, vi } from 'vitest'

import {
	duplicatePurchaseGuard,
	regionalAllowedForQuantity,
} from './purchase-guardrails'
import { showEvergreenEndedNotice } from './subscriber-marketing/evergreen-offer-notice'
import {
	clearRegionalSelection,
	couponOpensSale,
	inlineBuyLabel,
	resolveCohortViewCouponGate,
	resolveCouponIdForPricing,
	resolvePricingLoaderCoupon,
	showRegionalReason,
	seatsTaken,
	showRegionalOffer,
	showRegionalToggle,
	type RegionalOfferInput,
	type SeatRow,
} from './pricing-decisions'

const bools = [false, true]

describe('couponOpensSale', () => {
	const now = new Date('2026-12-20T00:00:00Z')
	const coupon = {
		restrictedToProductId: 'product',
		status: 1,
		expires: null,
		maxUses: -1,
		usedCount: 3,
		fields: { bypassSoldOut: true },
	}
	it.each([
		['for this product', {}, true],
		['for any product', { restrictedToProductId: null }, true],
		['with a use left', { maxUses: 4 }, true],
		['that has not run out', { expires: '2026-12-21T00:00:00Z' }, true],
		['for another product', { restrictedToProductId: 'other' }, false],
		['that is used up', { maxUses: 3 }, false],
		['that has run out', { expires: '2026-12-19T00:00:00Z' }, false],
		['that is switched off', { status: 0 }, false],
		['without the setting', { fields: {} }, false],
	])('a coupon %s', (_, change, opens) => {
		expect(couponOpensSale({ ...coupon, ...change }, 'product', now)).toBe(
			opens,
		)
	})

	it('no coupon', () => {
		expect(couponOpensSale(undefined, 'product', now)).toBe(false)
	})
})

describe('showRegionalOffer', () => {
	// The mobile note's old rule: a coupon and nothing else.
	const legacyMobile = (i: RegionalOfferInput) => i.hasRegionalCoupon
	// The desktop box's rule, which the new decision keeps.
	const desktop = (i: RegionalOfferInput) =>
		i.allowPurchase &&
		i.isPPPEnabled &&
		i.hasRegionalCoupon &&
		!i.isPreviouslyPurchased &&
		!i.isDowngrade &&
		!i.isTeamPurchaseActive

	const all: RegionalOfferInput[] = []
	for (const allowPurchase of bools)
		for (const isPPPEnabled of bools)
			for (const hasRegionalCoupon of bools)
				for (const isPreviouslyPurchased of bools)
					for (const isDowngrade of bools)
						for (const isTeamPurchaseActive of bools)
							all.push({
								allowPurchase,
								isPPPEnabled,
								hasRegionalCoupon,
								isPreviouslyPurchased,
								isDowngrade,
								isTeamPurchaseActive,
							})

	it('covers every one of the 64 input combinations', () => {
		expect(all).toHaveLength(64)
		for (const input of all)
			expect(showRegionalOffer(input), JSON.stringify(input)).toBe(
				desktop(input),
			)
	})

	it('shows only for a single-seat buyer who can still buy', () => {
		expect(showRegionalOffer(all.at(-1)!)).toBe(false)
		expect(
			showRegionalOffer({
				allowPurchase: true,
				isPPPEnabled: true,
				hasRegionalCoupon: true,
				isPreviouslyPurchased: false,
				isDowngrade: false,
				isTeamPurchaseActive: false,
			}),
		).toBe(true)
	})

	it('legacy mobile rule offered it where desktop hides it (team mode included)', () => {
		const wrong = all.filter((i) => legacyMobile(i) && !desktop(i))
		expect(wrong.some((i) => i.isTeamPurchaseActive)).toBe(true)
		expect(wrong.some((i) => i.isPreviouslyPurchased)).toBe(true)
		expect(wrong.some((i) => i.isDowngrade)).toBe(true)
		expect(wrong.some((i) => !i.allowPurchase)).toBe(true)
		for (const i of wrong) expect(showRegionalOffer(i)).toBe(false)
	})
})

describe('showRegionalToggle', () => {
	// The widget's old rule: the offer alone decided, whatever the quantity.
	const legacy = (i: { quantity: number; regionalOfferAvailable: boolean }) =>
		i.regionalOfferAvailable

	const cases = [1, 2, 3, 4, 5].flatMap((quantity) =>
		bools.map((regionalOfferAvailable) => ({
			quantity,
			regionalOfferAvailable,
		})),
	)

	it.each(cases)('quantity=$quantity offer=$regionalOfferAvailable', (i) => {
		expect(showRegionalToggle(i)).toBe(
			i.quantity === 1 && i.regionalOfferAvailable,
		)
	})

	it('legacy predicate showed the toggle at team quantities', () => {
		const wrong = cases.filter((i) => legacy(i) && !showRegionalToggle(i))
		expect(wrong.map((i) => i.quantity)).toEqual([2, 3, 4, 5])
	})

	it('agrees with the checkout guard for quantities 1..5', () => {
		for (const quantity of [1, 2, 3, 4, 5]) {
			const refused =
				duplicatePurchaseGuard({
					productType: null,
					quantity,
					existing: [],
					regionalCouponApplied: true,
				}) === 'regional-team-not-allowed'
			expect(
				showRegionalToggle({ quantity, regionalOfferAvailable: true }),
			).toBe(!refused)
		}
	})
})

describe('clearRegionalSelection', () => {
	const types = ['ppp', 'bulk', 'special', undefined, null]
	it('clears a regional coupon exactly when checkout would refuse it', () => {
		for (const quantity of [1, 2, 3, 4, 5]) {
			const refused =
				duplicatePurchaseGuard({
					productType: null,
					quantity,
					existing: [],
					regionalCouponApplied: true,
				}) === 'regional-team-not-allowed'
			expect(
				clearRegionalSelection({ quantity, activeCouponType: 'ppp' }),
			).toBe(refused)
			expect(regionalAllowedForQuantity(quantity)).toBe(!refused)
			expect(showRegionalReason({ quantity, regionalOfferExists: true })).toBe(
				refused,
			)
			expect(showRegionalReason({ quantity, regionalOfferExists: false })).toBe(
				false,
			)
		}
	})
	it('never clears a non-regional coupon, at any quantity', () => {
		for (const quantity of [1, 2, 3, 4, 5])
			for (const activeCouponType of types.filter((t) => t !== 'ppp'))
				expect(clearRegionalSelection({ quantity, activeCouponType })).toBe(
					false,
				)
	})
})

describe('inlineBuyLabel', () => {
	it('never says Buy Now when sold out', () => {
		const legacy = () => 'Buy Now'
		expect(legacy()).toBe('Buy Now') // the bug: ignored isSoldOut
		expect(inlineBuyLabel({ isSoldOut: true })).toBe('Sold Out')
		expect(inlineBuyLabel({ isSoldOut: false })).toBe('Buy Now')
	})
})

describe('seatsTaken', () => {
	// The old counter: every row, whatever its status or kind.
	const legacy = (rows: SeatRow[]) => rows.length

	const statuses = [
		'Valid',
		'Restricted',
		'Refunded',
		'Disputed',
		'Banned',
		'',
		null,
	]
	const holds = (status: string | null) =>
		status === 'Valid' || status === 'Restricted'

	it('single purchases: a seat only while Valid or Restricted', () => {
		for (const status of statuses)
			expect(seatsTaken([{ status }]), String(status)).toBe(
				holds(status) ? 1 : 0,
			)
	})

	it('bulk purchases: seat quantity from the bulk coupon, only while holding', () => {
		for (const status of statuses) {
			const row = { status, bulkCouponId: 'c', bulkCouponMaxUses: 5 }
			expect(seatsTaken([row]), String(status)).toBe(holds(status) ? 5 : 0)
		}
	})

	it('a bulk row with no usable quantity still holds one seat', () => {
		for (const bulkCouponMaxUses of [null, undefined, 0, -1])
			expect(
				seatsTaken([{ status: 'Valid', bulkCouponId: 'c', bulkCouponMaxUses }]),
			).toBe(1)
	})

	it('one bulk row plus N redeemed seats is maxUses, not maxUses + N', () => {
		const bulk: SeatRow = {
			status: 'Valid',
			bulkCouponId: 'c',
			bulkCouponMaxUses: 5,
		}
		for (const n of [0, 1, 2, 5]) {
			const redemptions: SeatRow[] = Array.from({ length: n }, () => ({
				status: 'Valid',
				redeemedBulkCouponId: 'c',
			}))
			expect(seatsTaken([bulk, ...redemptions]), String(n)).toBe(5)
			expect(legacy([bulk, ...redemptions])).toBe(1 + n)
		}
	})

	it('a redeemed seat stays a seat when its bulk purchase no longer holds', () => {
		for (const status of ['Refunded', 'Banned']) {
			expect(
				seatsTaken([
					{ status, bulkCouponId: 'c', bulkCouponMaxUses: 5 },
					{ status: 'Valid', redeemedBulkCouponId: 'c' },
					{ status: 'Restricted', redeemedBulkCouponId: 'c' },
					{ status: 'Refunded', redeemedBulkCouponId: 'c' },
				]),
			).toBe(2)
		}
	})

	it('a redemption of a coupon bought on another product still counts one', () => {
		expect(
			seatsTaken([{ status: 'Valid', redeemedBulkCouponId: 'other' }]),
		).toBe(1)
	})

	it('add-seat purchases share one coupon with a raised maxUses: counted once', () => {
		const rows: SeatRow[] = [
			{ status: 'Valid', bulkCouponId: 'c', bulkCouponMaxUses: 8 },
			{ status: 'Valid', bulkCouponId: 'c', bulkCouponMaxUses: 8 },
		]
		expect(seatsTaken(rows)).toBe(8)
		expect(legacy(rows)).toBe(2)
		// one of the two refunded: the coupon still holds the seats
		expect(seatsTaken([{ ...rows[0]!, status: 'Refunded' }, rows[1]!])).toBe(8)
		// both refunded: none
		expect(seatsTaken(rows.map((r) => ({ ...r, status: 'Refunded' })))).toBe(0)
		// separate coupons add up
		expect(
			seatsTaken([
				...rows,
				{ status: 'Valid', bulkCouponId: 'd', bulkCouponMaxUses: 3 },
			]),
		).toBe(11)
	})

	it('mixes rows and differs from the legacy count', () => {
		const rows: SeatRow[] = [
			{ status: 'Valid' },
			{ status: 'Restricted' },
			{ status: 'Refunded' },
			{ status: 'Valid', bulkCouponId: 'c', bulkCouponMaxUses: 10 },
			{ status: 'Refunded', bulkCouponId: 'd', bulkCouponMaxUses: 3 },
		]
		expect(legacy(rows)).toBe(5)
		expect(seatsTaken(rows)).toBe(12)
		expect(seatsTaken([])).toBe(0)
	})
})

describe('showEvergreenEndedNotice', () => {
	// The old rule: show whenever the offer ended.
	const legacy = (status: string) => status === 'ended'

	it('hides for owners, shows only for an ended offer to a non-owner', () => {
		for (const status of ['none', 'open', 'ended'] as const)
			for (const viewerOwnsProduct of bools) {
				expect(showEvergreenEndedNotice({ status, viewerOwnsProduct })).toBe(
					status === 'ended' && !viewerOwnsProduct,
				)
			}
		expect(legacy('ended')).toBe(true) // the bug: owners saw it too
	})
})

describe('resolveCouponIdForPricing', () => {
	it('prefers couponIdFromCoupon, then valid couponFromCode, else undefined', () => {
		expect(
			resolveCouponIdForPricing({
				couponIdFromCoupon: 'comp-1',
				couponFromCode: { id: 'code-1', isValid: true },
			}),
		).toBe('comp-1')
		expect(
			resolveCouponIdForPricing({
				couponFromCode: { id: 'code-1', isValid: true },
			}),
		).toBe('code-1')
		expect(
			resolveCouponIdForPricing({
				couponFromCode: { id: 'code-bad', isValid: false },
			}),
		).toBeUndefined()
		expect(
			resolveCouponIdForPricing({
				couponFromCode: { id: 'code-1', isValid: true },
				validCoupon: false,
			}),
		).toBeUndefined()
		expect(resolveCouponIdForPricing({})).toBeUndefined()
	})
})

describe('resolvePricingLoaderCoupon precedence', () => {
	const now = new Date('2026-12-21T12:00:00.000Z')
	const defaultCoupon = {
		id: 'coupon-sale-149',
		merchantCouponId: 'mc-sale-149',
	}
	const validCodeCoupon = {
		id: 'coupon-code-199',
		isValid: true,
		merchantCoupon: { id: 'mc-code-199' },
	}
	const invalidCodeCoupon = {
		id: 'coupon-code-invalid',
		isValid: false,
		merchantCoupon: { id: 'mc-code-invalid' },
	}

	const couponTable: Record<
		string,
		{
			id: string
			merchantCoupon?: { id?: string | null } | null
			expires?: Date | string | null
			maxUses?: number | null
			usedCount?: number | null
		}
	> = {
		'coupon-comp-0': {
			id: 'coupon-comp-0',
			merchantCoupon: { id: 'mc-comp-0' },
		},
		'coupon-code-199': {
			id: 'coupon-code-199',
			merchantCoupon: { id: 'mc-code-199' },
		},
		'coupon-no-merchant': {
			id: 'coupon-no-merchant',
			merchantCoupon: null,
		},
		'coupon-expired': {
			id: 'coupon-expired',
			merchantCoupon: { id: 'mc-expired' },
			expires: new Date('2026-12-20T00:00:00.000Z'),
		},
		'coupon-used-up': {
			id: 'coupon-used-up',
			merchantCoupon: { id: 'mc-used-up' },
			maxUses: 1,
			usedCount: 1,
		},
	}

	const cases = [
		{
			name: 'code only (no couponIdFromCoupon, no default)',
			input: { couponFromCode: validCodeCoupon },
			expected: {
				merchantCouponId: 'mc-code-199',
				usedCouponId: 'coupon-code-199',
				source: 'code',
			},
		},
		{
			name: 'comp only (couponIdFromCoupon only, no default)',
			input: { couponIdFromCoupon: 'coupon-comp-0' },
			expected: {
				merchantCouponId: 'mc-comp-0',
				usedCouponId: 'coupon-comp-0',
				source: 'comp',
			},
		},
		{
			name: 'default only',
			input: { defaultCoupon },
			expected: {
				merchantCouponId: 'mc-sale-149',
				usedCouponId: 'coupon-sale-149',
				source: 'default',
			},
		},
		{
			name: 'code + default (code wins)',
			input: {
				couponFromCode: validCodeCoupon,
				couponIdFromCoupon: validCodeCoupon.id,
				defaultCoupon,
			},
			expected: {
				merchantCouponId: 'mc-code-199',
				usedCouponId: 'coupon-code-199',
				source: 'code',
			},
		},
		{
			name: 'valid couponFromCode without couponIdFromCoupon + default (code wins)',
			input: { couponFromCode: validCodeCoupon, defaultCoupon },
			expected: {
				merchantCouponId: 'mc-code-199',
				usedCouponId: 'coupon-code-199',
				source: 'code',
			},
		},
		{
			name: 'comp + default (comp wins)',
			input: { couponIdFromCoupon: 'coupon-comp-0', defaultCoupon },
			expected: {
				merchantCouponId: 'mc-comp-0',
				usedCouponId: 'coupon-comp-0',
				source: 'comp',
			},
		},
		{
			name: 'comp + valid code + default (comp couponIdFromCoupon wins)',
			input: {
				couponIdFromCoupon: 'coupon-comp-0',
				couponFromCode: validCodeCoupon,
				defaultCoupon,
			},
			expected: {
				merchantCouponId: 'mc-comp-0',
				usedCouponId: 'coupon-comp-0',
				source: 'comp',
			},
		},
		{
			name: 'invalid code + default (default wins)',
			input: { couponFromCode: invalidCodeCoupon, defaultCoupon },
			expected: {
				merchantCouponId: 'mc-sale-149',
				usedCouponId: 'coupon-sale-149',
				source: 'default',
			},
		},
		{
			name: 'comp/code with no merchantCoupon + default (falls back to default, matching prices-formatted)',
			input: { couponIdFromCoupon: 'coupon-no-merchant', defaultCoupon },
			expected: {
				merchantCouponId: 'mc-sale-149',
				usedCouponId: 'coupon-sale-149',
				source: 'default',
			},
		},
		{
			name: 'comp/code with no merchantCoupon and no default (falls back to no coupon)',
			input: { couponIdFromCoupon: 'coupon-no-merchant' },
			expected: {
				merchantCouponId: undefined,
				usedCouponId: undefined,
				source: 'none',
			},
		},
		{
			name: 'expired lookup coupon + default (falls back to default)',
			input: { couponIdFromCoupon: 'coupon-expired', defaultCoupon },
			expected: {
				merchantCouponId: 'mc-sale-149',
				usedCouponId: 'coupon-sale-149',
				source: 'default',
			},
		},
		{
			name: 'used-up lookup coupon + default (falls back to default)',
			input: { couponIdFromCoupon: 'coupon-used-up', defaultCoupon },
			expected: {
				merchantCouponId: 'mc-sale-149',
				usedCouponId: 'coupon-sale-149',
				source: 'default',
			},
		},
		{
			name: 'none (no code, no comp, no default)',
			input: {},
			expected: {
				merchantCouponId: undefined,
				usedCouponId: undefined,
				source: 'none',
			},
		},
	]

	it.each(cases)('$name', async ({ input, expected }) => {
		const lookupCouponById = vi.fn(
			async (id: string) => couponTable[id] ?? null,
		)
		await expect(
			resolvePricingLoaderCoupon({ ...input, lookupCouponById, now }),
		).resolves.toEqual(expected)
	})
})

describe('resolveCohortViewCouponGate', () => {
	const now = new Date('2026-12-21T12:00:00.000Z')
	const defaultCouponExpiresIso = '2026-12-22T07:59:59.000Z'
	const defaultCoupon = {
		id: 'coupon-sale-149',
		merchantCouponId: 'mc-sale-149',
	}
	const lookupCouponById = async (id: string) => {
		if (id === 'coupon-comp-0') {
			return { id, merchantCoupon: { id: 'mc-comp-0' } }
		}
		if (id === 'coupon-code-199') {
			return { id, merchantCoupon: { id: 'mc-code-199' } }
		}
		if (id === 'coupon-expired') {
			return {
				id,
				merchantCoupon: { id: 'mc-expired' },
				expires: new Date('2026-12-20T00:00:00.000Z'),
			}
		}
		return null
	}

	const gateCases = [
		{
			name: 'comp -> disarmed, keeps comp coupon id',
			loaderInput: { couponIdFromCoupon: 'coupon-comp-0', defaultCoupon },
			expected: {
				activeDefaultCouponExpiresIso: null,
				clientCouponId: 'coupon-comp-0',
				clearExplicitCouponProps: false,
			},
		},
		{
			name: 'code -> disarmed, keeps code coupon id',
			loaderInput: {
				couponIdFromCoupon: 'coupon-code-199',
				couponFromCode: {
					id: 'coupon-code-199',
					isValid: true,
					merchantCoupon: { id: 'mc-code-199' },
				},
				defaultCoupon,
			},
			expected: {
				activeDefaultCouponExpiresIso: null,
				clientCouponId: 'coupon-code-199',
				clearExplicitCouponProps: false,
			},
		},
		{
			name: 'default -> armed, clears explicit coupon props',
			loaderInput: { defaultCoupon },
			expected: {
				activeDefaultCouponExpiresIso: defaultCouponExpiresIso,
				clientCouponId: undefined,
				clearExplicitCouponProps: true,
			},
		},
		{
			name: 'rejected comp (expired lookup) + default -> armed, clears rejected comp',
			loaderInput: { couponIdFromCoupon: 'coupon-expired', defaultCoupon },
			expected: {
				activeDefaultCouponExpiresIso: defaultCouponExpiresIso,
				clientCouponId: undefined,
				clearExplicitCouponProps: true,
			},
		},
		{
			name: 'rejected code (invalid) + default -> armed, clears rejected code',
			loaderInput: {
				couponFromCode: {
					id: 'coupon-code-invalid',
					isValid: false,
					merchantCoupon: { id: 'mc-code-invalid' },
				},
				defaultCoupon,
			},
			expected: {
				activeDefaultCouponExpiresIso: defaultCouponExpiresIso,
				clientCouponId: undefined,
				clearExplicitCouponProps: true,
			},
		},
		{
			name: 'none -> disarmed, clears explicit coupon props',
			loaderInput: {},
			expected: {
				activeDefaultCouponExpiresIso: null,
				clientCouponId: undefined,
				clearExplicitCouponProps: true,
			},
		},
	]

	it.each(gateCases)('$name', async ({ loaderInput, expected }) => {
		const resolvedLoaderCoupon = await resolvePricingLoaderCoupon({
			...loaderInput,
			lookupCouponById,
			now,
		})
		expect(
			resolveCohortViewCouponGate({
				resolvedLoaderCoupon,
				defaultCouponExpiresIso,
			}),
		).toEqual(expected)
	})
})
