import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import StripeProvider from '@coursebuilder/commerce/stripe-provider'
import NextCourseBuilder from '@coursebuilder/next'

const PRODUCT_ID = 'prod-cohort-1'
const PRICE_ID = 'price-cohort-1'
const MERCHANT_ACCOUNT_ID = 'ma-stripe-1'
const MERCHANT_PRODUCT_ID = 'mp-cohort-1'
const MERCHANT_PRICE_ID = 'mprice-cohort-1'
const STRIPE_PRODUCT_ID = 'prod_stripe_cohort_1'
const STRIPE_PRICE_ID = 'price_stripe_cohort_1'
const SALE_SITE_COUPON_ID = 'coupon-sale-149'
const SALE_MERCHANT_COUPON_ID = 'mc-sale-149'
const STRIPE_COUPON_ID = 'stripe_coupon_150_off'
const ENTITLEMENT_SITE_COUPON_ID = 'coupon-credit-expired'
const ENTITLEMENT_MERCHANT_COUPON_ID = 'mc-credit-expired'
const ENTITLEMENT_TYPE_ID = 'ent-type-special-credit'
const UNIT_AMOUNT_DOLLARS = 299
const UNIT_AMOUNT_CENTS = 29_900
const SALE_DISCOUNT_CENTS = 15_000
const SALE_TOTAL_CENTS = 14_900

const state = vi.hoisted(() => ({
	saleCouponExpires: new Date('2026-12-21T08:00:00.000Z'),
	entitlementCouponExpires: new Date('2026-12-21T08:00:00.000Z'),
	verifiedUserId: undefined as string | undefined,
}))

const stripeFakes = vi.hoisted(() => ({
	getPrice: vi.fn(),
	createCoupon: vi.fn(),
	createPromotionCode: vi.fn(),
	createCheckoutSession: vi.fn(),
	expireCheckoutSession: vi.fn(),
	getCouponPercentOff: vi.fn(),
	createCustomer: vi.fn(),
	getCheckoutSession: vi.fn(),
}))

function buildFakeDbAdapter() {
	const product = {
		id: PRODUCT_ID,
		name: 'AI Coding for Real Engineers',
		status: 1,
		type: 'cohort',
		quantityAvailable: -1,
		fields: {
			state: 'published',
			visibility: 'public',
			slug: 'ai-coding-for-real-engineers',
		},
		price: {
			id: PRICE_ID,
			productId: PRODUCT_ID,
			unitAmount: UNIT_AMOUNT_DOLLARS,
			status: 1,
			createdAt: new Date('2026-12-01T00:00:00.000Z'),
			fields: {},
		},
	}

	const merchantCoupons: Record<string, any> = {
		[SALE_MERCHANT_COUPON_ID]: {
			id: SALE_MERCHANT_COUPON_ID,
			identifier: STRIPE_COUPON_ID,
			merchantAccountId: MERCHANT_ACCOUNT_ID,
			type: 'special',
			status: 1,
			percentageDiscount: 0,
			amountDiscount: SALE_DISCOUNT_CENTS,
		},
		[ENTITLEMENT_MERCHANT_COUPON_ID]: {
			id: ENTITLEMENT_MERCHANT_COUPON_ID,
			identifier: 'stripe_coupon_credit',
			merchantAccountId: MERCHANT_ACCOUNT_ID,
			type: 'special credit',
			status: 1,
			percentageDiscount: 0,
			amountDiscount: 10_000,
		},
	}

	const buildSiteCoupons = (): Record<string, any> => ({
		[SALE_SITE_COUPON_ID]: {
			id: SALE_SITE_COUPON_ID,
			code: null,
			merchantCouponId: SALE_MERCHANT_COUPON_ID,
			restrictedToProductId: PRODUCT_ID,
			status: 1,
			default: true,
			expires: state.saleCouponExpires,
			maxUses: -1,
			usedCount: 0,
			percentageDiscount: 0,
			amountDiscount: SALE_DISCOUNT_CENTS,
			fields: {},
			createdAt: new Date('2026-12-01T00:00:00.000Z'),
		},
		[ENTITLEMENT_SITE_COUPON_ID]: {
			id: ENTITLEMENT_SITE_COUPON_ID,
			code: null,
			merchantCouponId: ENTITLEMENT_MERCHANT_COUPON_ID,
			restrictedToProductId: PRODUCT_ID,
			status: 1,
			default: false,
			expires: state.entitlementCouponExpires,
			maxUses: 1,
			usedCount: 0,
			percentageDiscount: 0,
			amountDiscount: 10_000,
			fields: { exclusive: true },
			createdAt: new Date('2026-12-01T00:00:00.000Z'),
		},
	})

	const adapter: Record<string, any> = {
		// Standard cohort product: authoritative hook returns null -> legacy path.
		authoritativePrice: async () => null,
		getProduct: async (id: string) => (id === PRODUCT_ID ? product : null),
		getPriceForProduct: async (productId: string, priceId?: string) => {
			if (productId !== PRODUCT_ID) return null
			if (priceId && priceId !== PRICE_ID) return null
			return product.price
		},
		getMerchantAccount: async () => ({
			id: MERCHANT_ACCOUNT_ID,
			provider: 'stripe',
			status: 1,
		}),
		getMerchantProductForProductId: async (productId: string) =>
			productId === PRODUCT_ID
				? {
						id: MERCHANT_PRODUCT_ID,
						productId: PRODUCT_ID,
						merchantAccountId: MERCHANT_ACCOUNT_ID,
						identifier: STRIPE_PRODUCT_ID,
						status: 1,
					}
				: null,
		getMerchantPriceForProductId: async (merchantProductId: string) =>
			merchantProductId === MERCHANT_PRODUCT_ID
				? {
						id: MERCHANT_PRICE_ID,
						merchantAccountId: MERCHANT_ACCOUNT_ID,
						merchantProductId: MERCHANT_PRODUCT_ID,
						priceId: PRICE_ID,
						identifier: STRIPE_PRICE_ID,
						status: 1,
					}
				: null,
		getMerchantPriceForPriceId: async (
			merchantProductId: string,
			priceId: string,
		) =>
			merchantProductId === MERCHANT_PRODUCT_ID && priceId === PRICE_ID
				? {
						id: MERCHANT_PRICE_ID,
						merchantAccountId: MERCHANT_ACCOUNT_ID,
						merchantProductId: MERCHANT_PRODUCT_ID,
						priceId: PRICE_ID,
						identifier: STRIPE_PRICE_ID,
						status: 1,
					}
				: null,
		getMerchantCoupon: async (id: string) => merchantCoupons[id] ?? null,
		getMerchantCouponsForTypeAndPercent: async () => [],
		getMerchantCouponForTypeAndPercent: async () => null,
		getMerchantCouponForTypeAndAmount: async () => null,
		createMerchantCoupon: async (input: any) => ({
			id: `mc-created-${input.identifier}`,
			...input,
			status: 1,
		}),
		// Matches PlanetScale / adapter-drizzle: getCoupon returns stored rows
		// regardless of expires; getDefaultCoupon filters gte(coupon.expires, now).
		getCoupon: async (id: string) => buildSiteCoupons()[id] ?? null,
		getCouponForDisplay: async (id: string) => buildSiteCoupons()[id] ?? null,
		getDefaultCoupon: async (productIds?: string[]) => {
			if (productIds && !productIds.includes(PRODUCT_ID)) return null
			const sale = buildSiteCoupons()[SALE_SITE_COUPON_ID]
			if (!sale || sale.status !== 1 || !sale.default) return null
			if (sale.expires && sale.expires < new Date()) return null
			return {
				defaultCoupon: sale,
				defaultMerchantCoupon: merchantCoupons[SALE_MERCHANT_COUPON_ID],
			}
		},
		getUser: async (id: string) =>
			id === 'user-buyer-1'
				? { id: 'user-buyer-1', email: 'buyer@example.test', name: 'Buyer' }
				: null,
		getMerchantCustomerForUserId: async () => ({
			id: 'mcust-1',
			identifier: 'cus_test_buyer_1',
			merchantAccountId: MERCHANT_ACCOUNT_ID,
			userId: 'user-buyer-1',
		}),
		getPurchasesForUser: async () => [],
		getPurchase: async () => null,
		getUpgradableProducts: async () => [],
		getEntitlementTypeByName: async (name: string) =>
			name === 'apply_special_credit' ? { id: ENTITLEMENT_TYPE_ID } : null,
		getEntitlementsForUser: async ({ userId }: { userId: string }) =>
			userId === 'user-buyer-1'
				? [
						{
							userId: 'user-buyer-1',
							sourceType: 'COUPON',
							sourceId: ENTITLEMENT_SITE_COUPON_ID,
							entitlementType: ENTITLEMENT_TYPE_ID,
							deletedAt: null,
							expiresAt: null,
						},
					]
				: [],
		getCouponWithBulkPurchases: async () => null,
		getTotalPurchasesForProduct: async () => 0,
	}

	return adapter
}

const fakeAdapter = vi.hoisted(() => ({ current: null as any }))

vi.mock('next/headers', () => ({
	headers: vi.fn(async () => new Headers()),
	cookies: vi.fn(async () => ({
		get: () => undefined,
		getAll: () => [],
	})),
}))
vi.mock('@/db', () => ({
	get courseBuilderAdapter() {
		return fakeAdapter.current
	},
	db: {
		query: {
			purchases: { findMany: vi.fn(async () => []) },
		},
	},
}))
vi.mock('@/db/schema', () => ({ purchases: {} }))
vi.mock('@/lib/products-query', () => ({
	getProduct: vi.fn(async (id: string) => fakeAdapter.current.getProduct(id)),
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: vi.fn(async () => ({
		session: state.verifiedUserId
			? { user: { id: state.verifiedUserId, email: 'buyer@example.test' } }
			: null,
	})),
}))
vi.mock('@/lib/purchase-disputes', () => ({
	isUserBlockedFromPurchasing: vi.fn(async () => false),
}))

import { protectCommerceRequest } from '@/coursebuilder/protect-commerce-request'
import { paidCouponPricingView } from '@/lib/paid-coupon-pricing-view'

function createRealCheckoutPostHandler() {
	const stripeProvider = StripeProvider({
		errorRedirectUrl: 'https://www.aihero.dev/error',
		baseSuccessUrl: 'https://www.aihero.dev',
		cancelUrl: 'https://www.aihero.dev/cohorts/ai-coding-for-real-engineers',
		paymentsAdapter: stripeFakes as any,
	})

	const {
		handlers: { POST: courseBuilderPOST },
	} = NextCourseBuilder({
		baseUrl: 'https://www.aihero.dev',
		basePath: '/api/coursebuilder',
		adapter: paidCouponPricingView(fakeAdapter.current) as any,
		providers: [stripeProvider],
		getCurrentUser: async () =>
			state.verifiedUserId
				? ({
						id: state.verifiedUserId,
						email: 'buyer@example.test',
						name: 'Buyer',
					} as any)
				: null,
		authConfig: {} as any,
	})

	return async (request: NextRequest) => {
		const { request: protectedRequest } = await protectCommerceRequest(request)
		if (protectedRequest instanceof Response) return protectedRequest
		return (courseBuilderPOST as (req: NextRequest) => Promise<Response>)(
			protectedRequest,
		)
	}
}

describe('server checkout path rejects expired coupon IDs from cached HTML or open tabs', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.useFakeTimers()
		state.verifiedUserId = undefined
		state.saleCouponExpires = new Date('2026-12-21T08:00:00.000Z')
		state.entitlementCouponExpires = new Date('2026-12-21T08:00:00.000Z')
		fakeAdapter.current = buildFakeDbAdapter()

		stripeFakes.getPrice.mockResolvedValue({
			id: STRIPE_PRICE_ID,
			product: STRIPE_PRODUCT_ID,
			active: true,
			currency: 'usd',
			billing_scheme: 'per_unit',
			transform_quantity: null,
			unit_amount: UNIT_AMOUNT_CENTS,
			recurring: null,
			livemode: false,
			type: 'one_time',
		})
		stripeFakes.getCouponPercentOff.mockResolvedValue(0)
		stripeFakes.createCoupon.mockResolvedValue('stripe_created_coupon')
		stripeFakes.createPromotionCode.mockResolvedValue('promo_test_149')
		stripeFakes.createCheckoutSession.mockImplementation(async (params: any) => {
			const hasDiscount =
				Array.isArray(params.discounts) && params.discounts.length > 0
			const discountCents = hasDiscount
				? UNIT_AMOUNT_CENTS - Number(params.metadata.expectedTotalCents)
				: 0
			return {
				id: 'cs_test_checkout_1',
				url: 'https://checkout.stripe.test/c/pay/cs_test_checkout_1',
				status: 'open',
				amount_subtotal: UNIT_AMOUNT_CENTS,
				total_details: { amount_discount: discountCents },
				metadata: params.metadata,
			}
		})
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it('control: applies the $149 sale coupon before expiry through the real checkout pipeline', async () => {
		vi.setSystemTime(new Date('2026-12-21T07:59:00.000Z'))
		const postCheckout = createRealCheckoutPostHandler()

		const req = new NextRequest(
			`https://www.aihero.dev/api/coursebuilder/checkout/stripe?productId=${PRODUCT_ID}&priceId=${PRICE_ID}&couponId=${SALE_MERCHANT_COUPON_ID}&usedCouponId=${SALE_SITE_COUPON_ID}&quantity=1&bulk=false&cancelUrl=https%3A%2F%2Fwww.aihero.dev%2Fcohorts%2Ftest`,
			{ method: 'POST' },
		)

		const res = await postCheckout(req)
		expect(res.status).toBe(302)
		const location = new URL(res.headers.get('location')!)
		expect(location.searchParams.get('checkoutUrl')).toBe(
			'https://checkout.stripe.test/c/pay/cs_test_checkout_1',
		)
		expect(location.searchParams.get('couponId')).toBe(SALE_MERCHANT_COUPON_ID)
		expect(location.searchParams.get('usedCouponId')).toBe(SALE_SITE_COUPON_ID)
		expect(stripeFakes.createPromotionCode).toHaveBeenCalledTimes(1)
		expect(stripeFakes.createCheckoutSession).toHaveBeenCalledTimes(1)
		const sessionParams = stripeFakes.createCheckoutSession.mock.calls[0]![0]
		expect(sessionParams.discounts).toEqual([{ promotion_code: 'promo_test_149' }])
		expect(sessionParams.metadata.expectedTotalCents).toBe(
			String(SALE_TOTAL_CENTS),
		)
		expect(sessionParams.metadata.subtotalCents).toBe(String(UNIT_AMOUNT_CENTS))
		expect(sessionParams.metadata.pricingCandidate).toBe('sale')
	})

	it.each([
		{
			label: 'both couponId and usedCouponId from cached HTML',
			query: `couponId=${SALE_MERCHANT_COUPON_ID}&usedCouponId=${SALE_SITE_COUPON_ID}`,
		},
		{
			label: 'expired merchant couponId alone',
			query: `couponId=${SALE_MERCHANT_COUPON_ID}`,
		},
		{
			label: 'expired site usedCouponId alone',
			query: `usedCouponId=${SALE_SITE_COUPON_ID}`,
		},
	])(
		'strips expired coupon ($label) after expiry and charges full unit price',
		async ({ query }) => {
			// 1 second AFTER the sale coupon expired
			vi.setSystemTime(new Date('2026-12-21T08:00:01.000Z'))
			const postCheckout = createRealCheckoutPostHandler()

			const req = new NextRequest(
				`https://www.aihero.dev/api/coursebuilder/checkout/stripe?productId=${PRODUCT_ID}&priceId=${PRICE_ID}&${query}&quantity=1&bulk=false&cancelUrl=https%3A%2F%2Fwww.aihero.dev%2Fcohorts%2Ftest`,
				{ method: 'POST' },
			)

			const res = await postCheckout(req)
			expect(res.status).toBe(302)
			const location = new URL(res.headers.get('location')!)
			expect(location.searchParams.get('checkoutUrl')).toBe(
				'https://checkout.stripe.test/c/pay/cs_test_checkout_1',
			)
			expect(location.searchParams.get('couponId')).toBeNull()
			expect(location.searchParams.get('usedCouponId')).toBeNull()
			expect(stripeFakes.createCoupon).not.toHaveBeenCalled()
			expect(stripeFakes.createPromotionCode).not.toHaveBeenCalled()
			expect(stripeFakes.createCheckoutSession).toHaveBeenCalledTimes(1)

			const sessionParams = stripeFakes.createCheckoutSession.mock.calls[0]![0]
			expect(sessionParams.discounts).toEqual([])
			expect(sessionParams.metadata.expectedTotalCents).toBe(
				String(UNIT_AMOUNT_CENTS),
			)
			expect(sessionParams.metadata.subtotalCents).toBe(
				String(UNIT_AMOUNT_CENTS),
			)
			expect(sessionParams.metadata.pricingCandidate).toBe('base')
			expect(sessionParams.metadata.usedCouponId).toBeUndefined()
			expect(sessionParams.metadata.discountAmount).toBeUndefined()
		},
	)

	it('strips an expired exclusive entitlement coupon for a signed-in buyer and charges full price', async () => {
		state.verifiedUserId = 'user-buyer-1'
		vi.setSystemTime(new Date('2026-12-21T08:00:01.000Z'))
		const postCheckout = createRealCheckoutPostHandler()

		const req = new NextRequest(
			`https://www.aihero.dev/api/coursebuilder/checkout/stripe?productId=${PRODUCT_ID}&priceId=${PRICE_ID}&couponId=${ENTITLEMENT_MERCHANT_COUPON_ID}&usedCouponId=${ENTITLEMENT_SITE_COUPON_ID}&quantity=1&bulk=false&cancelUrl=https%3A%2F%2Fwww.aihero.dev%2Fcohorts%2Ftest`,
			{ method: 'POST' },
		)

		const res = await postCheckout(req)
		expect(res.status).toBe(302)
		expect(stripeFakes.createCoupon).not.toHaveBeenCalled()
		expect(stripeFakes.createPromotionCode).not.toHaveBeenCalled()
		expect(stripeFakes.createCheckoutSession).toHaveBeenCalledTimes(1)

		const sessionParams = stripeFakes.createCheckoutSession.mock.calls[0]![0]
		expect(sessionParams.discounts).toEqual([])
		expect(sessionParams.metadata.expectedTotalCents).toBe(
			String(UNIT_AMOUNT_CENTS),
		)
		expect(sessionParams.metadata.pricingCandidate).toBe('base')
		expect(sessionParams.metadata.usedCouponId).toBeUndefined()
	})
})
