import { afterEach, expect, it, vi } from 'vitest'
import { guardC5CompSelectors } from './adapter-guard'

type Adapter = Parameters<typeof guardC5CompSelectors>[0]
type Settlement = Parameters<Adapter['createMerchantChargeAndPurchase']>[0]
type Claim = Parameters<Adapter['redeemFullPriceCoupon']>[0]
const unusualKey = 'bátch-coupon-synthetic'

function fixture(resolvesToComp: (key: string) => Promise<boolean>) {
	const settle = vi.fn()
	const redeem = vi.fn()
	const refuse = vi.fn()
	const adapter = guardC5CompSelectors({
		createMerchantChargeAndPurchase: settle,
		redeemFullPriceCoupon: redeem,
		getCoupon: vi.fn(),
		getCouponWithBulkPurchases: vi.fn(),
		couponForIdOrCode: vi.fn(),
	}, refuse, resolvesToComp)
	return { adapter, settle, redeem, refuse }
}

afterEach(() => { vi.useRealTimers() })

it('does not query for generated legacy keys, including with the feature flag off', async () => {
	const query = vi.fn(async () => { throw new Error('unexpected alias query') })
	const { adapter, settle, redeem } = fixture(query)
	const paid = { usedCouponId: 'coupon_alpha-99' } as Settlement
	const free = { couponId: 'coupon_alpha-99' } as Claim
	await adapter.createMerchantChargeAndPurchase(paid)
	await adapter.redeemFullPriceCoupon(free)
	expect(query).not.toHaveBeenCalled()
	expect(settle).toHaveBeenCalledWith(paid)
	expect(redeem).toHaveBeenCalledWith(free)
})

it('settles money without unknown coupon attribution when the alias query throws', async () => {
	const query = vi.fn(async () => { throw new Error('synthetic DB failure') })
	const { adapter, settle } = fixture(query)
	await adapter.createMerchantChargeAndPurchase({ usedCouponId: unusualKey } as Settlement)
	expect(query).toHaveBeenCalledOnce()
	expect(settle.mock.calls).toEqual([[{ usedCouponId: undefined }]])
})

it('never dispatches an ambiguous free claim to the legacy redeemer when the alias query throws', async () => {
	const query = vi.fn(async () => { throw new Error('synthetic DB failure') })
	const { adapter, redeem, refuse } = fixture(query)
	const input = { couponId: unusualKey } as Claim
	await adapter.redeemFullPriceCoupon(input)
	expect(query).toHaveBeenCalledOnce()
	expect(redeem).not.toHaveBeenCalled()
	expect(refuse.mock.calls).toEqual([[input]])
})

it('never waits more than the bounded alias budget before settling money', async () => {
	vi.useFakeTimers()
	const { adapter, settle } = fixture(() => new Promise(() => {}))
	const result = adapter.createMerchantChargeAndPurchase({ usedCouponId: unusualKey } as Settlement)
	await vi.advanceTimersByTimeAsync(49)
	expect(settle).not.toHaveBeenCalled()
	await vi.advanceTimersByTimeAsync(1)
	await result
	expect(settle.mock.calls).toEqual([[{ usedCouponId: undefined }]])
})
