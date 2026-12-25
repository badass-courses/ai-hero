import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
	const inserted: Record<string, unknown>[] = []
	return {
		inserted,
		ability: { can: vi.fn((_action: string, _subject: string) => false) },
		transaction: vi.fn(async (fn: (trx: unknown) => Promise<void>) =>
			fn({
				insert: () => ({
					values: async (row: Record<string, unknown>) => {
						inserted.push(row)
					},
				}),
			}),
		),
		send: vi.fn(async () => undefined),
		fixedMerchantCoupon: vi.fn(async () => 'mc_fixed'),
	}
})

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/db', () => ({
	db: { transaction: mocks.transaction },
}))
vi.mock('@/db/schema', () => ({ coupon: {} }))
vi.mock('@/inngest/functions/coupon/grant-coupon-entitlements', () => ({
	GRANT_COUPON_ENTITLEMENTS_EVENT: 'coupon/grant-entitlements',
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: mocks.send } }))
vi.mock('@/lib/default-coupon-invalidation', () => ({
	invalidateDefaultCoupon: vi.fn(async () => undefined),
}))
vi.mock('@/lib/merchant-coupons', () => ({
	createOrFindMerchantCoupon: vi.fn(async () => 'mc_1'),
	createOrFindFixedMerchantCoupon: mocks.fixedMerchantCoupon,
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: vi.fn(async () => ({ ability: mocks.ability })),
}))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))

const couponActions = await import('./coupons-query')
const { createCoupon } = couponActions

const valid = {
	quantity: '2',
	maxUses: 1,
	discountType: 'percentage' as const,
	percentageDiscount: '0.25',
	status: 1,
	default: false,
	fields: {},
}
const contributor = (action: string, subject: string) =>
	subject === 'Content' && ['create', 'read', 'update'].includes(action)
const admin = (action: string, subject: string) =>
	action === 'manage' && subject === 'all'

describe('createCoupon is admin-only and bounded (sec-049)', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.inserted.length = 0
	})

	it('does not export the fixed merchant coupon helper as a server action', () => {
		expect(couponActions).not.toHaveProperty('createOrFindFixedMerchantCoupon')
	})

	it('does not create a fixed merchant coupon for a contributor', async () => {
		mocks.ability.can.mockImplementation(contributor)
		await expect(
			createCoupon({ ...valid, discountType: 'fixed', amountDiscount: 2000 }),
		).resolves.toEqual([])
		expect(mocks.fixedMerchantCoupon).not.toHaveBeenCalled()
	})

	it('uses the fixed merchant coupon helper for an admin', async () => {
		mocks.ability.can.mockImplementation(admin)
		const codes = await createCoupon({
			...valid,
			discountType: 'fixed',
			amountDiscount: 2000,
		})
		expect(codes).toHaveLength(2)
		expect(mocks.fixedMerchantCoupon).toHaveBeenCalledTimes(1)
		expect(mocks.fixedMerchantCoupon).toHaveBeenCalledWith(2000, false)
		expect(mocks.inserted.map((row) => row.merchantCouponId)).toEqual([
			'mc_fixed',
			'mc_fixed',
		])
	})

	it('creates nothing for a contributor', async () => {
		mocks.ability.can.mockImplementation(contributor)
		await expect(
			createCoupon({ ...valid, percentageDiscount: '1', quantity: '1000' }),
		).resolves.toEqual([])
		expect(mocks.transaction).not.toHaveBeenCalled()
		expect(mocks.send).not.toHaveBeenCalled()
	})

	it('creates the requested codes for an admin', async () => {
		mocks.ability.can.mockImplementation(admin)
		const codes = await createCoupon(valid)
		expect(codes).toHaveLength(2)
		expect(mocks.inserted).toHaveLength(2)
		for (const { id } of mocks.inserted)
			expect(id).toMatch(/^coupon_[0-9a-z]{16}$/)
	})

	it('makes active codes unless the form says otherwise', async () => {
		mocks.ability.can.mockImplementation(admin)
		const { status: _status, ...unsaid } = valid
		await createCoupon(unsaid as never)
		for (const { status } of mocks.inserted) expect(status).toBe(1)
	})

	it.each([
		['quantity above 1000', { quantity: '1001' }],
		['quantity of 0', { quantity: '0' }],
		['non-numeric quantity', { quantity: '1e9' }],
		['discount above 100%', { percentageDiscount: '1.5' }],
		['negative discount', { percentageDiscount: '-0.5' }],
		['maxUses of 0', { maxUses: 0 }],
	])('refuses %s', async (_label, patch) => {
		mocks.ability.can.mockImplementation(admin)
		await expect(createCoupon({ ...valid, ...patch })).rejects.toThrow()
		expect(mocks.inserted).toHaveLength(0)
	})

	it('never writes columns the form does not send', async () => {
		mocks.ability.can.mockImplementation(admin)
		await createCoupon({
			...valid,
			quantity: '1',
			usedCount: -1000,
			id: 'attacker-chosen',
		} as never)
		expect(mocks.inserted[0]).not.toHaveProperty('usedCount')
		expect(mocks.inserted[0]!.id).not.toBe('attacker-chosen')
	})

	it('does not emit Inngest expiry events during createCoupon writes', async () => {
		mocks.ability.can.mockImplementation(admin)
		const expires = new Date('2026-12-21T08:00:00.000Z')
		const codes = await createCoupon({
			...valid,
			quantity: '1',
			default: true,
			expires,
		})
		expect(codes).toHaveLength(1)
		expect(mocks.send).not.toHaveBeenCalled()
	})
})
