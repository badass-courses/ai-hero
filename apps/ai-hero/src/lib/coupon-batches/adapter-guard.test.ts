import { afterEach, expect, it, vi } from 'vitest'
import { guardC5CompSelectors } from './adapter-guard'

type Adapter = Parameters<typeof guardC5CompSelectors>[0]
type Settlement = Parameters<Adapter['createMerchantChargeAndPurchase']>[0]
type Claim = Parameters<Adapter['redeemFullPriceCoupon']>[0]
const unusualKey = 'ｃ５ｈａｓｈ＿synthetic'

function fixture(resolvesToComp: (key: string, signal: AbortSignal) => Promise<boolean>) {
	const settle = vi.fn()
	const redeem = vi.fn()
	const privateRedeem = vi.fn()
	const warn = vi.fn()
	const receipt = { id: 'batch-coupon-synthetic', code: 'synthetic-digest' }
	const adapter = guardC5CompSelectors({
		createMerchantChargeAndPurchase: settle,
		redeemFullPriceCoupon: redeem,
		getCoupon: vi.fn().mockResolvedValue(receipt),
		getCouponWithBulkPurchases: vi.fn().mockResolvedValue({ ...receipt, bulkPurchases: [] }),
		couponForIdOrCode: vi.fn(),
	}, privateRedeem, resolvesToComp, warn)
	return { adapter, settle, redeem, privateRedeem, warn }
}

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllEnvs()
})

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

it('keeps #820 paid settlement behavior without querying unusual keys when off', async () => {
	vi.stubEnv('AIH_COUPON_BATCH_ENABLED', '')
	delete process.env.AIH_COUPON_BATCH_ENABLED
	const query = vi.fn(async () => true)
	const { adapter, settle, warn } = fixture(query)
	const input = { usedCouponId: 'legacy.sale+synthetic' } as Settlement
	const receipt = { id: 'synthetic-paid-receipt' }
	settle.mockResolvedValue(receipt)
	expect(await adapter.createMerchantChargeAndPurchase(input)).toBe(receipt)
	expect(await adapter.createMerchantChargeAndPurchase({ usedCouponId: 'c5hash_synthetic' } as Settlement)).toBe(receipt)
	expect(settle.mock.calls).toEqual([[input], [{ usedCouponId: undefined }]])
	expect(query).not.toHaveBeenCalled()
	expect(warn).not.toHaveBeenCalled()
})

it.each(['error', 'timeout'] as const)('keeps paid attribution but refuses an ambiguous flag-on free claim on alias lookup %s', async (reason) => {
	vi.stubEnv('AIH_COUPON_BATCH_ENABLED', 'true')
	vi.useFakeTimers()
	const cancel = vi.fn()
	const query = vi.fn((_key: string, signal?: AbortSignal) => reason === 'error'
		? Promise.reject(new Error('synthetic DB failure with private details'))
		: new Promise<boolean>(() => { signal?.addEventListener('abort', cancel) }))
	const { adapter, settle, redeem, privateRedeem, warn } = fixture(query)
	const paid = { usedCouponId: unusualKey } as Settlement
	const free = { couponId: unusualKey } as Claim
	const settled = adapter.createMerchantChargeAndPurchase(paid)
	const claimed = adapter.redeemFullPriceCoupon(free)
	if (reason === 'timeout') {
		await vi.advanceTimersByTimeAsync(49)
		expect(settle).not.toHaveBeenCalled()
		expect(warn).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
	}
	await settled
	expect.soft(await claimed).toEqual({ purchase: null, redeemingForCurrentUser: false, error: { message: 'coupon-is-invalid' } })
	expect(query.mock.calls).toHaveLength(2)
	expect(cancel).toHaveBeenCalledTimes(reason === 'timeout' ? 2 : 0)
	expect.soft(settle.mock.calls).toEqual([[paid]])
	expect(redeem).not.toHaveBeenCalled()
	expect.soft(privateRedeem).not.toHaveBeenCalled()
	expect.soft(warn.mock.calls).toEqual([
		['paid_settlement', reason],
		['free_claim', reason],
	])
})

it.each([
	[false, 'ｃ５ｈａｓｈ＿synthetic'],
	[false, 'legacy.sale+synthetic'],
	[true, 'legacy.sale+synthetic'],
	[true, 'legacy.Épreuve'],
] as const)('preserves main free-claim behaviour without an alias read (enabled=%s, key=%s)', async (enabled, couponId) => {
	vi.stubEnv('AIH_COUPON_BATCH_ENABLED', enabled ? 'true' : '')
	if (!enabled) delete process.env.AIH_COUPON_BATCH_ENABLED
	const query = vi.fn(async () => { throw new Error('unexpected alias lookup') })
	const { adapter, redeem, warn } = fixture(query)
	const reply = { purchase: { id: 'fixture' }, extra: 'unmodified' }
	redeem.mockResolvedValue(reply)
	const input = { couponId } as Claim
	expect(await adapter.redeemFullPriceCoupon(input)).toBe(reply)
	expect(redeem.mock.calls).toEqual([[input]])
	expect(query).not.toHaveBeenCalled()
	expect(warn).not.toHaveBeenCalled()
})

it('opens case-only comp receipt IDs but never exposes their stored code or accepts an alias', async () => {
	const { adapter } = fixture(async () => false)
	const upper = 'BATCH-COUPON-SYNTHETIC'
	expect(await adapter.getCoupon(upper)).toMatchObject({ id: upper.toLowerCase(), code: null })
	expect(await adapter.getCouponWithBulkPurchases(upper)).toMatchObject({ id: upper.toLowerCase(), code: null })
	expect(await adapter.getCoupon('bátch-coupon-synthetic')).toBeNull()
})
