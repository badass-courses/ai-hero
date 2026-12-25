import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	findCoupon: vi.fn(),
	insert: vi.fn(),
	hasHad: vi.fn(),
	buyers: ['user-1'],
}))

vi.mock('@/coursebuilder/stripe-provider', () => ({ stripeProvider: {} }))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (_: unknown, __: unknown, handler: unknown) => handler,
	},
}))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/server/personal-organizations', () => ({
	personalOrganizations: {
		ensurePersonalOrganizationWithLearnerRole: async () => ({
			organization: { id: 'org-1' },
			membership: { id: 'member-1' },
		}),
	},
}))
vi.mock('@/lib/account-credits', () => ({ hasHadAccountCredit: mocks.hasHad }))
vi.mock('@/lib/coupon-id', () => ({ newCouponId: () => 'coupon-new' }))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {},
	db: {
		query: {
			purchases: {
				findMany: async () =>
					mocks.buyers.map((id) => ({
						userId: id,
						user: { id },
						totalAmount: '50',
					})),
			},
			entitlementTypes: {
				findFirst: async () => ({ id: 'type-1', name: 'apply_special_credit' }),
			},
			merchantCoupon: { findFirst: async () => ({ id: 'merchant-50' }) },
			coupon: { findFirst: mocks.findCoupon },
			users: {
				findFirst: async () => ({ id: 'user-1', email: 'buyer@example.test' }),
			},
		},
		insert: () => ({ values: mocks.insert }),
	},
}))

import { createPPPCreditCouponsForPurchasers } from './create-ppp-credit-coupons-for-purchasers'

const run = () =>
	(createPPPCreditCouponsForPurchasers as any)({
		event: { data: { productId: 'old', restrictedToProductId: 'new' } },
		step: { run: (_: string, work: () => unknown) => work() },
	})

describe('createPPPCreditCouponsForPurchasers', () => {
	beforeEach(() => {
		mocks.buyers = ['user-1']
		mocks.insert.mockReset()
		mocks.hasHad.mockReset().mockResolvedValue(false)
		mocks.findCoupon.mockReset().mockResolvedValue(null)
	})

	it('gives buyers a coupon that is on, not one that was switched off', async () => {
		// The table holds one matching coupon, and it is off.
		mocks.findCoupon.mockImplementation(async ({ where }) => {
			const { sql, params } = new MySqlDialect().sqlToQuery(where)
			const asksForOn = /`status` = \?$/.test(sql.replace(/\)$/, ''))
			return asksForOn && params.at(-1) === 1 ? null : { id: 'coupon-off' }
		})

		await run()

		expect(mocks.insert).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'coupon-new', status: 1 }),
		)
		expect(mocks.insert).toHaveBeenCalledWith(
			expect.objectContaining({ userId: 'user-1', sourceId: 'coupon-new' }),
		)
	})

	it('skips a buyer who has had this credit', async () => {
		mocks.buyers = ['user-1', 'user-2']
		mocks.hasHad.mockImplementation(
			async (_: unknown, { userId }) => userId === 'user-1',
		)
		expect(await run()).toMatchObject({
			entitlementsGranted: 1,
			entitlementsSkipped: 1,
			grantedUserIds: ['user-2'],
			skippedUserIds: ['user-1'],
		})
		expect(mocks.hasHad).toHaveBeenCalledWith(expect.anything(), {
			userId: 'user-1',
			entitlementTypeId: 'type-1',
			fromProductId: 'old',
			forProductId: 'new',
			amountInCents: 5000,
		})
	})

	it('gives one credit for two purchases at the same price', async () => {
		mocks.buyers = ['user-1', 'user-1']
		expect(await run()).toMatchObject({ entitlementsGranted: 1 })
	})
})
