import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	findCoupon: vi.fn(),
	insert: vi.fn(),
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
vi.mock('@/lib/coupon-id', () => ({ newCouponId: () => 'coupon-new' }))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {},
	db: {
		query: {
			purchases: {
				findMany: async () => [
					{ userId: 'user-1', user: { id: 'user-1' }, totalAmount: '50' },
				],
			},
			entitlementTypes: {
				findFirst: async () => ({ id: 'type-1', name: 'apply_special_credit' }),
			},
			merchantCoupon: { findFirst: async () => ({ id: 'merchant-50' }) },
			coupon: { findFirst: mocks.findCoupon },
			users: {
				findFirst: async () => ({ id: 'user-1', email: 'buyer@example.test' }),
			},
			entitlements: { findFirst: async () => null },
		},
		insert: () => ({ values: mocks.insert }),
	},
}))

import { createPPPCreditCouponsForPurchasers } from './create-ppp-credit-coupons-for-purchasers'

describe('createPPPCreditCouponsForPurchasers', () => {
	it('gives buyers a coupon that is on, not one that was switched off', async () => {
		// The table holds one matching coupon, and it is off.
		mocks.findCoupon.mockImplementation(async ({ where }) => {
			const { sql, params } = new MySqlDialect().sqlToQuery(where)
			const asksForOn = /`status` = \?$/.test(sql.replace(/\)$/, ''))
			return asksForOn && params.at(-1) === 1 ? null : { id: 'coupon-off' }
		})

		await (createPPPCreditCouponsForPurchasers as any)({
			event: { data: { productId: 'old', restrictedToProductId: 'new' } },
			step: { run: (_: string, work: () => unknown) => work() },
		})

		expect(mocks.insert).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'coupon-new', status: 1 }),
		)
		expect(mocks.insert).toHaveBeenCalledWith(
			expect.objectContaining({ userId: 'user-1', sourceId: 'coupon-new' }),
		)
	})
})
