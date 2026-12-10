import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	SYNTHETIC_LIST,
	SYNTHETIC_POLICY_VERSION,
	syntheticPolicy,
} from './c5-pricing/synthetic-policy.test-fixture'
import { C5_PRODUCT_ID } from './c5-pricing/products'

const spies = vi.hoisted(() => ({
	cookies: vi.fn(() => {
		throw new Error('cookies() must never be called inside cached public cohort pricing')
	}),
	headers: vi.fn(() => {
		throw new Error('headers() must never be called inside cached public cohort pricing')
	}),
	getServerAuthSession: vi.fn(() => {
		throw new Error('getServerAuthSession() must never be called inside cached public cohort pricing')
	}),
	findFirstCohort: vi.fn(),
	dbSelect: vi.fn(),
	redisGet: vi.fn(),
	frontDeskPolicy: vi.fn(),
	adapterGetProduct: vi.fn(),
	adapterGetPriceForProduct: vi.fn(),
	adapterGetDefaultCoupon: vi.fn(),
	adapterGetMerchantCoupon: vi.fn(),
	adapterGetCoupon: vi.fn(),
	adapterGetCouponWithBulkPurchases: vi.fn(),
	adapterGetPurchasesForUser: vi.fn(),
	adapterGetMerchantCouponForTypeAndPercent: vi.fn(),
	adapterGetAvailableUpgradesForProduct: vi.fn(),
	getSeatsTaken: vi.fn(),
}))

// Fake ONLY Next cache wrapper (passthrough), request-API traps, and backing
// DB / Redis / front-desk transports. The entire real pricing chain
// (loadPublicCohortPageData -> getPricingData -> formatPricesForProduct ->
// c5AuthoritativePrice -> signedGiftFact / presentedEarlyBirdCode /
// trustedPricingCountry / c5PricingClosed / c5OpeningWindow + propsForCommerce)
// runs unmocked.
vi.mock('next/cache', () => ({
	unstable_cache: (fn: (...args: any[]) => any) => fn,
}))
vi.mock('next/headers', () => ({
	cookies: spies.cookies,
	headers: spies.headers,
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: spies.getServerAuthSession,
}))
vi.mock('@/server/logger', () => ({
	log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/env.mjs', () => ({
	env: {
		NEXT_PUBLIC_URL: 'https://www.aihero.dev',
		NEXTAUTH_SECRET: 'synthetic-test-secret',
		AIH_C5_PRICING_DISABLED: 'false',
	},
}))
vi.mock('@/server/redis-client', () => ({
	redis: {
		get: spies.redisGet,
	},
}))
vi.mock('@/lib/c5-pricing/front-desk-client', () => ({
	frontDeskData: () => ({
		policy: spies.frontDeskPolicy,
		bindingQuotes: vi.fn(async () => ({ ok: true, value: [] })),
	}),
}))
vi.mock('@/app/api/front-desk/hooks', () => ({
	hooks: {
		pricingFacts: vi.fn(async () => null),
	},
}))
vi.mock('@/lib/seats-taken-query', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/lib/seats-taken-query')>()
	return {
		...actual,
		getSeatsTaken: spies.getSeatsTaken,
	}
})
vi.mock('@/lib/default-coupon', () => ({
	getCachedDefaultCoupon: vi.fn(),
}))
vi.mock('@/lib/purchase-count', () => ({
	getPurchaseCount: vi.fn(),
}))
vi.mock('./certificates', () => ({
	checkCohortCertificateEligibilityFromWorkshops: vi.fn(),
}))
vi.mock('./entitlements-query', () => ({
	getAllUserEntitlements: vi.fn(),
}))
vi.mock('./progress', () => ({
	getModuleProgressForUser: vi.fn(),
}))

vi.mock('@/db', async () => {
	const dbMock = {
		query: {
			contentResource: {
				findFirst: spies.findFirstCohort,
			},
		},
		select: spies.dbSelect,
	}
	const courseBuilderAdapter = {
		getProduct: spies.adapterGetProduct,
		getPriceForProduct: spies.adapterGetPriceForProduct,
		getDefaultCoupon: spies.adapterGetDefaultCoupon,
		getMerchantCoupon: spies.adapterGetMerchantCoupon,
		getCoupon: spies.adapterGetCoupon,
		getCouponWithBulkPurchases: spies.adapterGetCouponWithBulkPurchases,
		getPurchasesForUser: spies.adapterGetPurchasesForUser,
		getMerchantCouponForTypeAndPercent:
			spies.adapterGetMerchantCouponForTypeAndPercent,
		availableUpgradesForProduct: spies.adapterGetAvailableUpgradesForProduct,
		authoritativePrice: async (request: any) =>
			(await import('./c5-pricing/server')).c5AuthoritativePrice(request),
	}
	return {
		db: dbMock,
		courseBuilderAdapter,
		rawCourseBuilderAdapter: courseBuilderAdapter,
		acquireDatabaseConnection: vi.fn(() => {
			throw new Error('acquireDatabaseConnection must not run for anonymous C5 pricing')
		}),
	}
})

import { loadPublicCohortPageData } from './cohorts-query'

const makeCohortRow = (productId: string, unitAmount: number) => ({
	id: `cohort-${productId}`,
	type: 'cohort',
	organizationId: null,
	createdById: 'user-1',
	createdByOrganizationMembershipId: null,
	createdAt: new Date('2029-12-01T00:00:00Z'),
	updatedAt: new Date('2029-12-01T00:00:00Z'),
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
			resourceId: `cohort-${productId}`,
			productId,
			position: 0,
			metadata: {},
			createdAt: new Date('2029-12-01T00:00:00Z'),
			updatedAt: new Date('2029-12-01T00:00:00Z'),
			deletedAt: null,
			product: {
				id: productId,
				organizationId: null,
				name: 'Software Factories for Real Engineers',
				key: 'c5',
				type: 'cohort',
				status: 1,
				quantityAvailable: -1,
				createdAt: new Date('2029-12-01T00:00:00Z'),
				fields: {
					state: 'published',
					visibility: 'public',
					slug: 'software-factories',
					openEnrollment: '2030-01-01T08:00:00.000Z',
					closeEnrollment: '2030-03-01T08:00:00.000Z',
				},
				price: {
					id: `price-${productId}`,
					productId,
					nickname: 'Standard',
					status: 1,
					unitAmount,
					createdAt: new Date('2029-12-01T00:00:00Z'),
					updatedAt: new Date('2029-12-01T00:00:00Z'),
					fields: {},
				},
			},
		},
	],
})

describe('loadPublicCohortPageData real pricing chain (zero request API calls)', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.useFakeTimers()
		// Inside the synthetic early window (2030-01-01..2030-02-01)
		vi.setSystemTime(new Date('2030-01-15T12:00:00.000Z'))
		vi.stubEnv('AIH_C5_PRICING_DISABLED', 'false')

		spies.redisGet.mockResolvedValue('true')
		spies.frontDeskPolicy.mockResolvedValue({
			ok: true,
			value: {
				version: SYNTHETIC_POLICY_VERSION,
				policy: syntheticPolicy(),
			},
		})
		spies.adapterGetDefaultCoupon.mockResolvedValue(null)
		spies.adapterGetMerchantCoupon.mockResolvedValue(null)
		spies.adapterGetCoupon.mockResolvedValue(null)
		spies.adapterGetCouponWithBulkPurchases.mockResolvedValue(null)
		spies.adapterGetPurchasesForUser.mockResolvedValue([])
		spies.adapterGetMerchantCouponForTypeAndPercent.mockResolvedValue(null)
		spies.adapterGetAvailableUpgradesForProduct.mockResolvedValue([])
		spies.getSeatsTaken.mockResolvedValue(0)
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.unstubAllEnvs()
	})

	it('prices C5 through the real authoritative hook without calling cookies() or headers()', async () => {
		const c5UnitDollars = SYNTHETIC_LIST / 100
		const row = makeCohortRow(C5_PRODUCT_ID, c5UnitDollars)
		const product = row.resourceProducts[0]!.product

		spies.findFirstCohort.mockResolvedValue(row)
		spies.adapterGetProduct.mockResolvedValue(product)
		spies.adapterGetPriceForProduct.mockResolvedValue(product.price)

		// Fake Drizzle select chains for c5OpeningWindow (products.fields) and
		// singleActivePrice (prices.id, prices.unitAmount).
		spies.dbSelect.mockImplementation((cols: Record<string, unknown>) => ({
			from: () => ({
				where: () => {
					const isPriceQuery = 'unitAmount' in cols
					const rows = isPriceQuery
						? [{ id: product.price.id, unitAmount: c5UnitDollars }]
						: [{ fields: product.fields }]
					const promise = Promise.resolve(rows)
					return Object.assign(promise, {
						limit: () => Promise.resolve(rows),
					})
				},
			}),
		}))

		const result = await loadPublicCohortPageData(
			'software-factories-for-real-engineers-xdy1m',
		)

		expect(result).not.toBeNull()
		const pricing = await result!.pricingDataLoader
		// 20% newBuyerEarlyPercent off SYNTHETIC_LIST ($1,000 -> $800), upper-bound anonymous decision
		expect(pricing.formattedPrice?.calculatedPrice).toBe(800)
		expect(pricing.formattedPrice?.authoritative?.kind).toBe('bounded')

		// Strictly zero Next request API calls anywhere in the chain
		expect(spies.cookies).not.toHaveBeenCalled()
		expect(spies.headers).not.toHaveBeenCalled()
		expect(spies.getServerAuthSession).not.toHaveBeenCalled()
	})

	it('prices a legacy non-C5 cohort through real getPricingData and propsForCommerce without calling cookies() or headers()', async () => {
		const row = makeCohortRow('product-legacy-c4', 499)
		const product = row.resourceProducts[0]!.product

		spies.findFirstCohort.mockResolvedValue(row)
		spies.adapterGetProduct.mockResolvedValue(product)
		spies.adapterGetPriceForProduct.mockResolvedValue(product.price)

		const result = await loadPublicCohortPageData(
			'software-factories-for-real-engineers-xdy1m',
		)

		expect(result).not.toBeNull()
		const pricing = await result!.pricingDataLoader
		expect(pricing.formattedPrice?.calculatedPrice).toBe(499)
		expect(result!.commerceProps.country).toBe('US')
		expect(spies.cookies).not.toHaveBeenCalled()
		expect(spies.headers).not.toHaveBeenCalled()
		expect(spies.getServerAuthSession).not.toHaveBeenCalled()
	})
})
