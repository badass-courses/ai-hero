import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(),
	getProduct: vi.fn(),
	getDefaultCoupon: vi.fn(),
	getPricingData: vi.fn(),
	propsForCommerce: vi.fn(),
	getSaleBannerData: vi.fn(),
	trustedCountrySeen: [] as (string | null)[],
}))

vi.mock('next/cache', () => ({
	unstable_cache: (fn: (...args: any[]) => any) => fn,
}))
vi.mock('next/headers', () => ({
	cookies: () => {
		throw new Error('cookies() must not be called in loadPublicCohortPageData')
	},
	headers: () => {
		throw new Error('headers() must not be called in loadPublicCohortPageData')
	},
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: () => {
		throw new Error(
			'getServerAuthSession() must not be called in loadPublicCohortPageData',
		)
	},
}))
vi.mock('@/server/logger', () => ({
	log: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://www.aihero.dev' },
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			contentResource: {
				findFirst: mocks.findFirst,
			},
		},
	},
	courseBuilderAdapter: {
		getProduct: mocks.getProduct,
		getDefaultCoupon: mocks.getDefaultCoupon,
	},
}))
vi.mock('@/lib/pricing-query', () => ({
	getPricingData: mocks.getPricingData,
}))
vi.mock('@/lib/coupon-display', () => ({
	propsForCommerce: mocks.propsForCommerce,
}))
vi.mock('@/lib/sale-banner', () => ({
	getSaleBannerData: mocks.getSaleBannerData,
}))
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

import { trustedPricingCountry } from '@/lib/c5-pricing/trusted-country'
import { loadPublicCohortPageData } from './cohorts-query'

const baseCohortRow = {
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
			productId: 'product-s00zs',
			position: 0,
			metadata: {},
			createdAt: new Date('2026-10-01T00:00:00Z'),
			updatedAt: new Date('2026-10-01T00:00:00Z'),
			deletedAt: null,
			product: {
				id: 'product-s00zs',
				organizationId: null,
				name: 'Software Factories for Real Engineers',
				key: 'c5',
				type: 'cohort',
				status: 1,
				quantityAvailable: 50,
				createdAt: new Date('2026-10-01T00:00:00Z'),
				fields: {
					state: 'published',
					visibility: 'public',
					slug: 'software-factories',
				},
				price: {
					id: 'price-1',
					productId: 'product-s00zs',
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

describe('loadPublicCohortPageData', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.trustedCountrySeen.length = 0
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2026-12-10T12:00:00Z'))
		mocks.findFirst.mockResolvedValue(baseCohortRow)
		mocks.getProduct.mockResolvedValue(
			baseCohortRow.resourceProducts[0]!.product,
		)
		mocks.propsForCommerce.mockResolvedValue({
			country: 'US',
			allowPurchase: true,
			products: [baseCohortRow.resourceProducts[0]!.product],
		})
		mocks.getSaleBannerData.mockResolvedValue(null)
		mocks.getPricingData.mockImplementation(async () => {
			mocks.trustedCountrySeen.push(await trustedPricingCountry())
			return {
				formattedPrice: { unitPrice: 299, calculatedPrice: 149 },
				purchaseToUpgrade: null,
				quantityAvailable: 42,
			}
		})
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it('loads anonymous pricing with trusted country scope and never touches cookies, headers, or auth', async () => {
		mocks.getDefaultCoupon.mockResolvedValue({
			defaultCoupon: {
				id: 'coupon-149',
				merchantCouponId: 'mc-149',
				amountDiscount: 15000,
				percentageDiscount: 0,
				expires: new Date('2026-12-21T07:59:59Z'),
				createdAt: new Date('2026-12-01T00:00:00Z'),
			},
		})

		const data = await loadPublicCohortPageData(
			'software-factories-for-real-engineers-xdy1m',
		)

		expect(data).not.toBeNull()
		expect(data!.product?.id).toBe('product-s00zs')
		expect(data!.defaultCoupon?.id).toBe('coupon-149')
		expect(data!.totalQuantity).toBe(50)
		expect(data!.quantityAvailable).toBe(42)
		expect(data!.purchaseCount).toBe(8)
		expect(mocks.trustedCountrySeen).toEqual(['US'])
		expect(mocks.getPricingData).toHaveBeenCalledWith({
			productId: 'product-s00zs',
			merchantCouponId: 'mc-149',
			usedCouponId: 'coupon-149',
		})
	})

	it('drops an expired default coupon, reprices, and strips expired coupon fields from commerceProps', async () => {
		const expiredCoupon = {
			id: 'coupon-expired',
			merchantCouponId: 'mc-expired',
			amountDiscount: 15000,
			percentageDiscount: 0,
			expires: new Date('2026-12-09T00:00:00Z'),
			createdAt: new Date('2026-12-01T00:00:00Z'),
		}
		mocks.getDefaultCoupon.mockResolvedValue({
			defaultCoupon: expiredCoupon,
		})
		// Simulate cached commerceProps that still carried the expired coupon
		mocks.propsForCommerce
			.mockResolvedValueOnce({
				country: 'US',
				allowPurchase: true,
				products: [baseCohortRow.resourceProducts[0]!.product],
				couponIdFromCoupon: 'coupon-expired',
				couponFromCode: expiredCoupon,
			})
			.mockResolvedValueOnce({
				country: 'US',
				allowPurchase: true,
				products: [baseCohortRow.resourceProducts[0]!.product],
				couponIdFromCoupon: 'coupon-expired',
				couponFromCode: expiredCoupon,
			})
		mocks.getPricingData
			.mockResolvedValueOnce({
				formattedPrice: { unitPrice: 299, calculatedPrice: 149 },
				purchaseToUpgrade: null,
				quantityAvailable: 42,
			})
			.mockResolvedValueOnce({
				formattedPrice: { unitPrice: 299, calculatedPrice: 299 },
				purchaseToUpgrade: null,
				quantityAvailable: 42,
			})

		const data = await loadPublicCohortPageData(
			'software-factories-for-real-engineers-xdy1m',
		)

		expect(data!.defaultCoupon).toBeNull()
		expect(data!.saleData).toBeNull()
		expect(mocks.getPricingData).toHaveBeenLastCalledWith({
			productId: 'product-s00zs',
		})
		expect(mocks.propsForCommerce).toHaveBeenCalledTimes(2)
		// Neither commerceProps nor pricingData may carry the expired coupon to checkout
		expect(data!.commerceProps.couponIdFromCoupon).toBeUndefined()
		expect(data!.commerceProps.couponFromCode).toBeUndefined()
		const resolvedPrice = await data!.pricingDataLoader
		expect(resolvedPrice.formattedPrice?.calculatedPrice).toBe(299)
		expect(JSON.stringify({ commerceProps: data!.commerceProps, resolvedPrice })).not.toContain(
			'coupon-expired',
		)
	})
})
