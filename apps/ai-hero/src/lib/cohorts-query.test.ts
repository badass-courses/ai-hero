import { afterEach, describe, expect, it, vi } from 'vitest'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { COMP_COOKIE } from './coupon-batches/browser-claim'
import { PRODUCT as COMP_PRODUCT } from './coupon-batches/namespace'

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(
		async (_options: { with?: Record<string, unknown> }) => null as any,
	),
	where: vi.fn(),
	logError: vi.fn(),
	logDebug: vi.fn(),
	getServerAuthSession: vi.fn(async () => ({ session: null, ability: null })),
	headers: vi.fn(async () => new Headers()),
	cookies: vi.fn(async () => ({ get: () => undefined as { value: string } | undefined })),
	getCoupon: vi.fn(async (_code: string) => null as any),
	couponForIdOrCode: vi.fn(async (_opts: any) => null as any),
	getPurchasesForUser: vi.fn(async () => [] as any[]),
	getCachedDefaultCoupon: vi.fn(async () => ({ defaultCoupon: null as any })),
	getPurchaseCount: vi.fn(async () => 0),
	getPricingData: vi.fn(async (opts: any) => ({
		formattedPrice: null,
		purchaseToUpgrade: null,
		quantityAvailable: -1,
		_opts: opts,
	})),
	getSaleBannerData: vi.fn(async () => null as any),
	c5CompAvailable: vi.fn(async () => false),
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {
		getCoupon: mocks.getCoupon,
		couponForIdOrCode: mocks.couponForIdOrCode,
		getPurchasesForUser: mocks.getPurchasesForUser,
	},
	db: {
		query: { contentResource: { findFirst: mocks.findFirst } },
		select: () => ({
			from: () => ({
				innerJoin: () => ({
					where: (predicate: unknown) => {
						mocks.where(predicate)
						return { orderBy: async () => [] }
					},
				}),
				where: async () => [{ quantityAvailable: -1 }],
			}),
		}),
	},
}))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('@/ability', () => ({ createAppAbility: vi.fn() }))
vi.mock('@/inngest/inngest.server', () => ({ inngest: {} }))
vi.mock('./progress', () => ({ getModuleProgressForUser: vi.fn() }))
vi.mock('./pricing-query', () => ({ getPricingData: mocks.getPricingData }))
vi.mock('./sale-banner', () => ({ getSaleBannerData: mocks.getSaleBannerData }))
vi.mock('./default-coupon', () => ({
	getCachedDefaultCoupon: mocks.getCachedDefaultCoupon,
}))
vi.mock('./purchase-count', () => ({
	getPurchaseCount: mocks.getPurchaseCount,
}))
vi.mock('@/lib/coupon-batches/free-selector', () => ({
	c5CompAvailable: mocks.c5CompAvailable,
}))
vi.mock('./entitlements-query', () => ({ getAllUserEntitlements: vi.fn() }))
vi.mock('./certificates', () => ({
	checkCohortCertificateEligibilityFromWorkshops: vi.fn(async () => ({
		hasCompletedCohort: false,
	})),
}))
vi.mock('@/server/logger', () => ({
	log: { error: mocks.logError, debug: mocks.logDebug },
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }))
vi.mock('next/headers', () => ({
	headers: mocks.headers,
	cookies: mocks.cookies,
}))

const couponTryRefused = vi.hoisted(() => vi.fn(async (_code: unknown) => false))
vi.mock('@/lib/coupon-tries', () => ({ couponTryRefused }))

import {
	getAllWorkshopsInCohort,
	getCachedCohort,
	getCohort,
	loadCohortPageData,
} from './cohorts-query'

const sqlText = (predicate: unknown) =>
	new MySqlDialect()
		.sqlToQuery(predicate as Parameters<MySqlDialect['sqlToQuery']>[0])
		.sql.toLowerCase()

describe('cohort live relation readers', () => {
	it('getAllWorkshopsInCohort excludes tombstoned workshop relations', async () => {
		await expect(getAllWorkshopsInCohort('test-cohort')).resolves.toEqual([])
		expect(sqlText(mocks.where.mock.calls.at(-1)?.[0])).toContain(
			'deletedat` is null',
		)
	})

	it('getCohort excludes detached workshop and lesson relations', async () => {
		await getCohort('test-cohort')
		const options = mocks.findFirst.mock.calls.at(-1)?.[0] as
			| {
					with: {
						resources: {
							where: unknown
							with: { resource: { with: { resources: { where: unknown } } } }
						}
					}
			  }
			| undefined
		if (!options) throw new Error('cohort query did not execute')
		expect(sqlText(options.with.resources.where)).toContain(
			'deletedat` is null',
		)
		expect(
			sqlText(options.with.resources.with.resource.with.resources.where),
		).toContain('deletedat` is null')
	})
})

describe('getCohort not-found handling', () => {
	it('is null with a debug log and no error log when no row matches', async () => {
		mocks.logError.mockClear()
		mocks.logDebug.mockClear()
		mocks.findFirst.mockResolvedValueOnce(null)

		await expect(getCohort('missing-cohort')).resolves.toBeNull()
		expect(mocks.logDebug).toHaveBeenCalledWith('cohort.not_found', {
			slugOrId: 'missing-cohort',
		})
		expect(mocks.logError).not.toHaveBeenCalled()
	})

	it('still logs cohort.parse.error for a malformed row', async () => {
		mocks.logError.mockClear()
		mocks.findFirst.mockResolvedValueOnce({ id: 'cohort-1' } as never)

		await expect(getCohort('cohort-1')).resolves.toBeNull()
		expect(mocks.logError).toHaveBeenCalledWith(
			'cohort.parse.error',
			expect.objectContaining({ cohortId: 'cohort-1' }),
		)
	})
})

describe('loadCohortPageData pricing loader coupon precedence and comp-cookie control', () => {
	const originalCompFlag = process.env.AIH_COUPON_BATCH_ENABLED

	afterEach(() => {
		if (originalCompFlag === undefined) {
			delete process.env.AIH_COUPON_BATCH_ENABLED
		} else {
			process.env.AIH_COUPON_BATCH_ENABLED = originalCompFlag
		}
		vi.clearAllMocks()
	})

	it.each([
		{ state: 'draft' },
		{ state: 'archived' },
		{ visibility: 'private' },
	])('keeps a %j cohort out of the public loaders', async (hidden) => {
		const row = makeCohortRow()
		const hiddenRow = { ...row, fields: { ...row.fields, ...hidden } }
		mocks.findFirst.mockResolvedValueOnce(hiddenRow)
		await expect(getCachedCohort('cohort-1')).resolves.toBeNull()
		mocks.findFirst.mockResolvedValueOnce(hiddenRow)
		// Server jobs load by id whatever the state.
		await expect(getCohort('cohort-1')).resolves.toMatchObject({
			id: 'cohort-1',
		})
		mocks.findFirst.mockResolvedValueOnce(hiddenRow)
		const noAbility = { session: null, ability: { can: () => false } } as never
		mocks.getServerAuthSession
			.mockResolvedValueOnce(noAbility)
			.mockResolvedValueOnce(noAbility)
		await expect(loadCohortPageData('cohort-1', {})).rejects.toThrow(
			'Cohort not found',
		)
	})

	it('keeps a deleted cohort out of the public loader', async () => {
		mocks.findFirst.mockResolvedValueOnce({
			...makeCohortRow(),
			deletedAt: new Date(),
		})
		await expect(getCachedCohort('cohort-1')).resolves.toBeNull()
	})

	function makeCohortRow(productId = COMP_PRODUCT) {
		return {
			id: 'cohort-1',
			type: 'cohort',
			organizationId: null,
			createdById: 'user-1',
			createdByOrganizationMembershipId: null,
			createdAt: new Date('2026-10-01T00:00:00Z'),
			updatedAt: new Date('2026-10-01T00:00:00Z'),
			deletedAt: null,
			fields: {
				slug: 'software-factories-for-real-engineers-xdy1m',
				title: 'Software Factories for Real Engineers',
				state: 'published',
				visibility: 'public',
				timezone: 'America/Los_Angeles',
			},
			resources: [],
			resourceProducts: [
				{
					resourceId: 'cohort-1',
					productId,
					position: 0,
					metadata: {},
					createdAt: new Date('2026-10-01T00:00:00Z'),
					updatedAt: new Date('2026-10-01T00:00:00Z'),
					deletedAt: null,
					product: {
						id: productId,
						organizationId: null,
						name: 'Software Factories for Real Engineers',
						key: 'c5',
						type: 'cohort',
						status: 1,
						quantityAvailable: -1,
						createdAt: new Date('2026-10-01T00:00:00Z'),
						fields: {
							state: 'published',
							visibility: 'public',
							slug: 'software-factories',
						},
						price: {
							id: 'price-1',
							productId,
							nickname: 'Standard',
							status: 1,
							unitAmount: 299,
							createdAt: new Date('2026-10-01T00:00:00Z'),
							updatedAt: new Date('2026-10-01T00:00:00Z'),
							fields: {},
						},
					},
				},
			],
		}
	}

	it('seeds pricingDataLoader with a valid ?code coupon ahead of an active default sale', async () => {
		mocks.findFirst.mockResolvedValueOnce(makeCohortRow())
		mocks.getCachedDefaultCoupon.mockResolvedValueOnce({
			defaultCoupon: {
				id: 'coupon-sale-149',
				merchantCouponId: 'mc-sale-149',
				expires: new Date('2026-12-22T07:59:59.000Z'),
			},
		})
		mocks.getCoupon.mockResolvedValueOnce({
			id: 'coupon-code-199',
			code: 'PARTNER100',
			maxUses: -1,
			usedCount: 0,
			expires: null,
			restrictedToProductId: COMP_PRODUCT,
			percentageDiscount: 0.33,
			merchantCouponId: 'mc-code-199',
			merchantCoupon: { id: 'mc-code-199' },
		})
		mocks.couponForIdOrCode.mockResolvedValueOnce({
			id: 'coupon-code-199',
			maxUses: -1,
			usedCount: 0,
			expires: null,
			merchantCoupon: { id: 'mc-code-199' },
		})

		const data = await loadCohortPageData(
			'software-factories-for-real-engineers-xdy1m',
			{ code: 'PARTNER100' },
		)

		expect(data.commerceProps.couponIdFromCoupon).toBe('coupon-code-199')
		expect(data.defaultCoupon?.id).toBe('coupon-sale-149')
		expect(data.resolvedLoaderCoupon).toEqual({
			merchantCouponId: 'mc-code-199',
			usedCouponId: 'coupon-code-199',
			source: 'code',
		})
		expect(mocks.getPricingData).toHaveBeenCalledWith({
			productId: COMP_PRODUCT,
			merchantCouponId: 'mc-code-199',
			usedCouponId: 'coupon-code-199',
		})
	})

	it('does not read a refused ?coupon id', async () => {
		const load = async () => {
			mocks.getCoupon.mockClear()
			mocks.couponForIdOrCode.mockClear()
			mocks.findFirst.mockResolvedValueOnce(makeCohortRow())
			await loadCohortPageData('cohort-1', { coupon: 'coupon_known' })
		}
		await load()
		expect(mocks.couponForIdOrCode).toHaveBeenCalledWith({
			couponId: 'coupon_known',
		})

		couponTryRefused.mockResolvedValue(true)
		try {
			await load()
			expect(couponTryRefused).toHaveBeenLastCalledWith('coupon_known')
			expect(mocks.couponForIdOrCode).not.toHaveBeenCalled()
			expect(mocks.getCoupon).not.toHaveBeenCalled()
		} finally {
			couponTryRefused.mockResolvedValue(false)
		}
	})

	it('returns source "default" when a supplied ?coupon id is expired and falls back to the active default sale', async () => {
		mocks.findFirst.mockResolvedValueOnce(makeCohortRow())
		mocks.getCachedDefaultCoupon.mockResolvedValueOnce({
			defaultCoupon: {
				id: 'coupon-sale-149',
				merchantCouponId: 'mc-sale-149',
				expires: new Date('2026-12-22T07:59:59.000Z'),
			},
		})
		mocks.getCoupon.mockResolvedValueOnce(null)
		mocks.couponForIdOrCode.mockResolvedValueOnce({
			id: 'coupon-expired-comp',
			maxUses: -1,
			usedCount: 0,
			expires: new Date('2026-01-01T00:00:00.000Z'),
			merchantCoupon: { id: 'mc-expired-comp' },
		})

		const data = await loadCohortPageData(
			'software-factories-for-real-engineers-xdy1m',
			{ coupon: 'coupon-expired-comp' },
		)

		expect(data.commerceProps.couponIdFromCoupon).toBe('coupon-expired-comp')
		expect(data.resolvedLoaderCoupon).toEqual({
			merchantCouponId: 'mc-sale-149',
			usedCouponId: 'coupon-sale-149',
			source: 'default',
		})
		expect(mocks.getPricingData).toHaveBeenCalledWith({
			productId: COMP_PRODUCT,
			merchantCouponId: 'mc-sale-149',
			usedCouponId: 'coupon-sale-149',
		})
	})

	it('keeps privateCompAvailable true for a comp-cookie visitor across default coupon expiry while clearing the expired default from pricingDataLoader', async () => {
		process.env.AIH_COUPON_BATCH_ENABLED = 'true'
		const slug = 'software-factories-for-real-engineers-xdy1m'
		const compSelector = `c5comp_${'a'.repeat(40)}`
		mocks.cookies.mockImplementation(async () => ({
			get: (name?: string) =>
				name === COMP_COOKIE ? { value: `/cohorts/${slug}~${compSelector}` } : undefined,
		}))
		mocks.c5CompAvailable.mockResolvedValue(true)

		// Before default expiry: comp offer is available, default sale seeds pricingDataLoader.
		mocks.findFirst.mockResolvedValueOnce(makeCohortRow(COMP_PRODUCT))
		mocks.getCachedDefaultCoupon.mockResolvedValueOnce({
			defaultCoupon: {
				id: 'coupon-sale-149',
				merchantCouponId: 'mc-sale-149',
				expires: new Date('2026-12-22T07:59:59.000Z'),
			},
		})
		const beforeExpiry = await loadCohortPageData(slug, {})
		expect(beforeExpiry.privateCompAvailable).toBe(true)
		expect(beforeExpiry.defaultCoupon?.id).toBe('coupon-sale-149')
		expect(beforeExpiry.resolvedLoaderCoupon).toEqual({
			merchantCouponId: 'mc-sale-149',
			usedCouponId: 'coupon-sale-149',
			source: 'default',
		})
		expect(mocks.getPricingData).toHaveBeenLastCalledWith({
			productId: COMP_PRODUCT,
			merchantCouponId: 'mc-sale-149',
			usedCouponId: 'coupon-sale-149',
		})

		// After default expiry: default coupon is gone, comp offer stays available, loader has no stale coupon.
		mocks.findFirst.mockResolvedValueOnce(makeCohortRow(COMP_PRODUCT))
		mocks.getCachedDefaultCoupon.mockResolvedValueOnce({ defaultCoupon: null })
		const afterExpiry = await loadCohortPageData(slug, {})
		expect(afterExpiry.privateCompAvailable).toBe(true)
		expect(afterExpiry.defaultCoupon).toBeNull()
		expect(afterExpiry.resolvedLoaderCoupon).toEqual({
			merchantCouponId: undefined,
			usedCouponId: undefined,
			source: 'none',
		})
		expect(mocks.getPricingData).toHaveBeenLastCalledWith({
			productId: COMP_PRODUCT,
			merchantCouponId: undefined,
			usedCouponId: undefined,
		})
	})
})
