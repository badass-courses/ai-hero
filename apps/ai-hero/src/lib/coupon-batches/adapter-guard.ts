import type { CouponPort, PurchasePort } from '@coursebuilder/core/ports'
import { DIGEST_PREFIX, ROW_PREFIX, inRowNamespace, isPrivateCompReference } from './namespace'

// These are ordinary generated IDs/codes. Under the deployed case-/accent-
// insensitive collation an ASCII key from this alphabet can only match a comp
// ID/digest if it already has its reserved ASCII prefix.
const outsideGeneratedAlphabet = /[^a-zA-Z0-9_-]/
const COLLATION_LOOKUP_BUDGET_MS = 50

function couldBeStoredCompAlias(key: string) {
	// Under the fixture's case-/accent-insensitive collation, printable ASCII
	// cannot introduce an alternative spelling of either stored prefix. Once
	// we hit Unicode or a control character, do not guess how MySQL folds it.
	// A known different ASCII prefix already rules out a stored comp.
	const leadingAscii = /^[\x20-\x7e]*/.exec(key)?.[0] ?? ''
	return leadingAscii.length < key.length &&
		[ROW_PREFIX, DIGEST_PREFIX].some((prefix) => prefix.startsWith(leadingAscii.toLowerCase()))
}

type LookupFailure = 'error' | 'timeout'
type LookupPath = 'paid_settlement' | 'free_claim'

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
	resolvesToComp: (key: string, signal: AbortSignal) => Promise<boolean>,
	warn: (path: LookupPath, reason: LookupFailure) => void | Promise<unknown>,
): T {
	const redeem = adapter.redeemFullPriceCoupon.bind(adapter)
	const settle = adapter.createMerchantChargeAndPurchase.bind(adapter)
	const getCoupon = adapter.getCoupon.bind(adapter)
	const getBulk = adapter.getCouponWithBulkPurchases.bind(adapter)
	const lookupLegacy = adapter.couponForIdOrCode.bind(adapter)
	async function classifyReference(key: string | undefined | null) {
		if (!key) return 'legacy'
		if (isPrivateCompReference(key)) return 'comp'
		if (!outsideGeneratedAlphabet.test(key)) return 'legacy'
		const controller = new AbortController()
		let timer: ReturnType<typeof setTimeout> | undefined
		try {
			return await Promise.race([
				resolvesToComp(key, controller.signal).then((matched) => matched ? 'comp' as const : 'legacy' as const),
				new Promise<'timeout'>((resolve) => {
					timer = setTimeout(() => {
						resolve('timeout')
						controller.abort()
					}, COLLATION_LOOKUP_BUDGET_MS)
				}),
			])
		} catch {
			return 'error'
		} finally {
			clearTimeout(timer)
		}
	}

	function warnUnknown(path: LookupPath, reason: LookupFailure) {
		// Never include the key or DB error, or wait for the log sink.
		try {
			void Promise.resolve(warn(path, reason)).catch(() => {})
		} catch {
			// Logging must not change the result of a payment or claim.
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
			return inRowNamespace(key) && key?.toLowerCase() === row.id.toLowerCase()
				? { ...row, code: null }
				: null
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
		createMerchantChargeAndPurchase(
			input: Parameters<PurchasePort['createMerchantChargeAndPurchase']>[0],
		) {
			const key = input.usedCouponId
			// #820 strips explicit private references without any database work.
			if (isPrivateCompReference(key)) return settle({ ...input, usedCouponId: undefined })
			if (process.env.AIH_COUPON_BATCH_ENABLED !== 'true') return settle(input)
			return classifyReference(key).then((reference) => {
				if (reference === 'comp') return settle({ ...input, usedCouponId: undefined })
				// Unconfirmed aliases must not silently lose paid attribution.
				if (reference !== 'legacy') warnUnknown('paid_settlement', reference)
				return settle(input)
			})
		},
		async redeemFullPriceCoupon(
			input: Parameters<PurchasePort['redeemFullPriceCoupon']>[0],
		) {
			const key = input.couponId
			// Match main on a disabled deployment, including its reserved-ref path.
			if (isPrivateCompReference(key)) return redeemComp(input)
			if (
				process.env.AIH_COUPON_BATCH_ENABLED !== 'true' ||
				!key ||
				!couldBeStoredCompAlias(key)
			) return redeem(input)
			const reference = await classifyReference(key)
			if (reference === 'legacy') return redeem(input)
			if (reference === 'comp') return redeemComp(input)
			warnUnknown('free_claim', reference)
			return {
				purchase: null,
				redeemingForCurrentUser: false,
				error: { message: 'coupon-is-invalid' },
			}
		},
	})
}
