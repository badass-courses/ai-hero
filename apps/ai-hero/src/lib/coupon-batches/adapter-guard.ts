import type { CouponPort, PurchasePort } from '@coursebuilder/core/ports'
import { inRowNamespace, isPrivateCompReference } from './namespace'

// These are ordinary generated IDs/codes. Under the deployed case-/accent-
// insensitive collation an ASCII key from this alphabet can only match a comp
// ID/digest if it already has its reserved ASCII prefix.
const outsideGeneratedAlphabet = /[^a-zA-Z0-9_-]/
const COLLATION_LOOKUP_BUDGET_MS = 50

type Paths = Pick<
	CouponPort,
	'getCoupon' | 'getCouponWithBulkPurchases' | 'couponForIdOrCode'
> &
	Pick<
		PurchasePort,
		'redeemFullPriceCoupon' | 'createMerchantChargeAndPurchase'
	>

/** Receipt readers resolve stored row IDs; selectors may only enter the free claim. */
export function guardC5CompSelectors<T extends Paths>(
	adapter: T,
	redeemComp: PurchasePort['redeemFullPriceCoupon'],
	resolvesToComp: (key: string) => Promise<boolean>,
): T {
	const redeem = adapter.redeemFullPriceCoupon.bind(adapter)
	const settle = adapter.createMerchantChargeAndPurchase.bind(adapter)
	const getCoupon = adapter.getCoupon.bind(adapter)
	const getBulk = adapter.getCouponWithBulkPurchases.bind(adapter)
	const lookupLegacy = adapter.couponForIdOrCode.bind(adapter)
	async function blockReference(key: string | undefined | null) {
		if (!key) return false
		if (isPrivateCompReference(key)) return true
		if (!outsideGeneratedAlphabet.test(key)) return false
		// Unknown attribution must not block payment, or let a private row be
		// counted as paid. It also must not authorize an ordinary redemption.
		let timer: ReturnType<typeof setTimeout> | undefined
		try {
			return await Promise.race([
				resolvesToComp(key),
				new Promise<true>((resolve) => {
					timer = setTimeout(() => resolve(true), COLLATION_LOOKUP_BUDGET_MS)
				}),
			])
		} catch {
			return true
		} finally {
			clearTimeout(timer)
		}
	}
	// MySQL's collation may resolve an accented or full-width key to a
	// reserved ASCII row. Make the authorization decision on the stored ID.
	function storedReceipt<T extends { id: string; code?: string | null }>(
		key: string | undefined,
		row: T | null,
	) {
		if (!row) return null
		if (inRowNamespace(row.id))
			return key === row.id ? { ...row, code: null } : null
		return inRowNamespace(key) ? null : row
	}
	return Object.assign(adapter, {
		async getCoupon(value: string) {
			if (isPrivateCompReference(value) && !inRowNamespace(value)) return null
			return storedReceipt(value, await getCoupon(value))
		},
		async getCouponWithBulkPurchases(value?: string) {
			if (isPrivateCompReference(value) && !inRowNamespace(value)) return null
			return storedReceipt(value, await getBulk(value))
		},
		async couponForIdOrCode(
			input: Parameters<CouponPort['couponForIdOrCode']>[0],
		) {
			if (
				isPrivateCompReference(input.code) ||
				isPrivateCompReference(input.couponId)
			)
				return null
			const row = await lookupLegacy(input)
			return inRowNamespace(row?.id) ? null : row
		},
		async createMerchantChargeAndPurchase(
			input: Parameters<PurchasePort['createMerchantChargeAndPurchase']>[0],
		) {
			// Never attach a comp reference to settled money, even on webhook replay.
			return (await blockReference(input.usedCouponId))
				? settle({ ...input, usedCouponId: undefined })
				: settle(input)
		},
		async redeemFullPriceCoupon(
			input: Parameters<PurchasePort['redeemFullPriceCoupon']>[0],
		) {
			if (await blockReference(input.couponId)) return redeemComp(input)
			return redeem(input)
		},
	})
}
