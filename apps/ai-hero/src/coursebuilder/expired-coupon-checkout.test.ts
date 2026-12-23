import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const ENTITLEMENT_SITE_COUPON_ID = 'coupon-credit-100'
const ENTITLEMENT_MERCHANT_COUPON_ID = 'mc-credit-100'
const STRIPE_CREDIT_COUPON_ID = 'stripe_coupon_credit'
const ENTITLEMENT_TYPE_ID = 'ent-type-special-credit'
const UNIT_AMOUNT_DOLLARS = 299
const UNIT_AMOUNT_CENTS = 29_900
const SALE_DISCOUNT_CENTS = 15_000
const SALE_TOTAL_CENTS = 14_900
const CREDIT_DISCOUNT_CENTS = 10_000
const CREDIT_TOTAL_CENTS = 19_900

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

const fakeDbAdapter = vi.hoisted(() => {
	const product = {
		id: 'prod-cohort-1',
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
			id: 'price-cohort-1',
			productId: 'prod-cohort-1',
			unitAmount: 299,
			status: 1,
			createdAt: new Date('2026-12-01T00:00:00.000Z'),
			fields: {},
		},
	}

	const merchantCoupons: Record<string, any> = {
		'mc-sale-149': {
			id: 'mc-sale-149',
			identifier: 'stripe_coupon_150_off',
			merchantAccountId: 'ma-stripe-1',
			type: 'special',
			status: 1,
			percentageDiscount: 0,
			amountDiscount: 15_000,
		},
		'mc-credit-100': {
			id: 'mc-credit-100',
			identifier: 'stripe_coupon_credit',
			merchantAccountId: 'ma-stripe-1',
			type: 'special credit',
			status: 1,
			percentageDiscount: 0,
			amountDiscount: 10_000,
		},
	}

	const buildSiteCoupons = (): Record<string, any> => ({
		'coupon-sale-149': {
			id: 'coupon-sale-149',
			code: null,
			merchantCouponId: 'mc-sale-149',
			restrictedToProductId: 'prod-cohort-1',
			status: 1,
			default: true,
			expires: state.saleCouponExpires,
			maxUses: -1,
			usedCount: 0,
			percentageDiscount: 0,
			amountDiscount: 15_000,
			fields: {},
			createdAt: new Date('2026-12-01T00:00:00.000Z'),
		},
		'coupon-credit-100': {
			id: 'coupon-credit-100',
			code: null,
			merchantCouponId: 'mc-credit-100',
			restrictedToProductId: 'prod-cohort-1',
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

	return {
		// Standard cohort product: authoritative hook returns null -> legacy path.
		authoritativePrice: async () => null,
		getProduct: async (id: string) => (id === 'prod-cohort-1' ? product : null),
		getPriceForProduct: async (productId: string, priceId?: string) => {
			if (productId !== 'prod-cohort-1') return null
			if (priceId && priceId !== 'price-cohort-1') return null
			return product.price
		},
		getMerchantAccount: async () => ({
			id: 'ma-stripe-1',
			provider: 'stripe',
			status: 1,
		}),
		getMerchantProductForProductId: async (productId: string) =>
			productId === 'prod-cohort-1'
				? {
						id: 'mp-cohort-1',
						productId: 'prod-cohort-1',
						merchantAccountId: 'ma-stripe-1',
						identifier: 'prod_stripe_cohort_1',
						status: 1,
					}
				: null,
		getMerchantPriceForProductId: async (merchantProductId: string) =>
			merchantProductId === 'mp-cohort-1'
				? {
						id: 'mprice-cohort-1',
						merchantAccountId: 'ma-stripe-1',
						merchantProductId: 'mp-cohort-1',
						priceId: 'price-cohort-1',
						identifier: 'price_stripe_cohort_1',
						status: 1,
					}
				: null,
		getMerchantPriceForPriceId: async (
			merchantProductId: string,
			priceId: string,
		) =>
			merchantProductId === 'mp-cohort-1' && priceId === 'price-cohort-1'
				? {
						id: 'mprice-cohort-1',
						merchantAccountId: 'ma-stripe-1',
						merchantProductId: 'mp-cohort-1',
						priceId: 'price-cohort-1',
						identifier: 'price_stripe_cohort_1',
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
			if (productIds && !productIds.includes('prod-cohort-1')) return null
			const sale = buildSiteCoupons()['coupon-sale-149']
			if (!sale || sale.status !== 1 || !sale.default) return null
			if (sale.expires && sale.expires < new Date()) return null
			return {
				defaultCoupon: sale,
				defaultMerchantCoupon: merchantCoupons['mc-sale-149'],
			}
		},
		getUser: async (id: string) =>
			id === 'user-buyer-1'
				? { id: 'user-buyer-1', email: 'buyer@example.test', name: 'Buyer' }
				: null,
		getMerchantCustomerForUserId: async () => ({
			id: 'mcust-1',
			identifier: 'cus_test_buyer_1',
			merchantAccountId: 'ma-stripe-1',
			userId: 'user-buyer-1',
		}),
		getPurchasesForUser: async () => [],
		getPurchase: async () => null,
		getUpgradableProducts: async () => [],
		getEntitlementTypeByName: async (name: string) =>
			name === 'apply_special_credit' ? { id: 'ent-type-special-credit' } : null,
		getEntitlementsForUser: async ({ userId }: { userId: string }) =>
			userId === 'user-buyer-1'
				? [
						{
							userId: 'user-buyer-1',
							sourceType: 'COUPON',
							sourceId: 'coupon-credit-100',
							entitlementType: 'ent-type-special-credit',
							deletedAt: null,
							expiresAt: null,
						},
					]
				: [],
		getCouponWithBulkPurchases: async () => null,
		getTotalPurchasesForProduct: async () => 0,
	}
})

vi.mock('next/headers', () => ({
	headers: vi.fn(async () => new Headers()),
	cookies: vi.fn(async () => ({
		get: () => undefined,
		getAll: () => [],
	})),
}))
vi.mock('@/env.mjs', () => ({
	env: {
		COURSEBUILDER_URL: 'https://www.aihero.dev',
		NEXT_PUBLIC_URL: 'https://www.aihero.dev',
		NEXT_PUBLIC_APP_NAME: 'ai-hero',
	},
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: fakeDbAdapter,
	rawCourseBuilderAdapter: fakeDbAdapter,
	db: {
		query: {
			purchases: { findMany: vi.fn(async () => []) },
			products: { findFirst: () => fakeDbAdapter.getProduct('prod-cohort-1') },
		},
	},
}))
vi.mock('@/db/schema', () => ({ purchases: {} }))
vi.mock('@/lib/products-query', () => ({
	getProduct: vi.fn(async (id: string) => fakeDbAdapter.getProduct(id)),
}))
vi.mock('@/server/auth', () => ({
	authOptions: {},
	getServerAuthSession: vi.fn(async () => ({
		session: state.verifiedUserId
			? {
					user: {
						id: state.verifiedUserId,
						email: 'buyer@example.test',
						name: 'Buyer',
					},
				}
			: null,
	})),
}))
vi.mock('@/lib/purchase-disputes', () => ({
	isUserBlockedFromPurchasing: vi.fn(async () => false),
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: vi.fn() } }))
vi.mock('@/lib/find-or-create-user', () => ({
	createUserWithPersonalOrg: vi.fn(),
}))
vi.mock('@/coursebuilder/email-list-provider', () => ({
	emailListProvider: {
		id: 'convertkit',
		name: 'ConvertKit',
		type: 'email-list',
		options: {},
	},
}))
vi.mock('@/coursebuilder/email-provider', () => ({
	emailProvider: { id: 'postmark', name: 'Postmark', type: 'email', options: {} },
}))
vi.mock('@/coursebuilder/openai-provider', () => ({
	openaiProvider: { id: 'openai', name: 'OpenAI', type: 'llm', options: {} },
}))
vi.mock('@/coursebuilder/transcript-provider', () => ({
	transcriptProvider: {
		id: 'deepgram',
		name: 'Deepgram',
		type: 'transcription',
		options: {},
	},
}))
vi.mock('@/coursebuilder/stripe-provider', async () => {
	const { default: StripeProvider } = await import(
		'@coursebuilder/commerce/stripe-provider'
	)
	return {
		stripeProvider: StripeProvider({
			errorRedirectUrl: 'https://www.aihero.dev/error',
			baseSuccessUrl: 'https://www.aihero.dev',
			cancelUrl: 'https://www.aihero.dev/cohorts/ai-coding-for-real-engineers',
			paymentsAdapter: stripeFakes as any,
		}),
	}
})

// Import the REAL production checkout handler wiring from course-builder-config.ts
// (which wraps courseBuilderAdapter in paidCouponPricingView at module init)
// alongside the REAL protectCommerceRequest gate.
import { commercePricingHandlers } from '@/coursebuilder/course-builder-config'
import { protectCommerceRequest } from '@/coursebuilder/protect-commerce-request'

async function postCheckoutThroughProductionWiring(request: NextRequest) {
	const { request: protectedRequest } = await protectCommerceRequest(request)
	if (protectedRequest instanceof Response) return protectedRequest
	return (
		commercePricingHandlers.POST as (req: NextRequest) => Promise<Response>
	)(protectedRequest)
}

describe('server checkout path (production commercePricingHandlers wiring) rejects expired coupon IDs', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.useFakeTimers()
		state.verifiedUserId = undefined
		state.saleCouponExpires = new Date('2026-12-21T08:00:00.000Z')
		state.entitlementCouponExpires = new Date('2026-12-21T08:00:00.000Z')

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
		stripeFakes.createPromotionCode.mockImplementation(async (params: any) =>
			params.coupon === STRIPE_CREDIT_COUPON_ID
				? 'promo_test_credit'
				: 'promo_test_149',
		)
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

		const req = new NextRequest(
			`https://www.aihero.dev/api/coursebuilder/checkout/stripe?productId=${PRODUCT_ID}&priceId=${PRICE_ID}&couponId=${SALE_MERCHANT_COUPON_ID}&usedCouponId=${SALE_SITE_COUPON_ID}&quantity=1&bulk=false&cancelUrl=https%3A%2F%2Fwww.aihero.dev%2Fcohorts%2Ftest`,
			{ method: 'POST' },
		)

		const res = await postCheckoutThroughProductionWiring(req)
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
		expect(sessionParams.discounts).toEqual([
			{ promotion_code: 'promo_test_149' },
		])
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

			const req = new NextRequest(
				`https://www.aihero.dev/api/coursebuilder/checkout/stripe?productId=${PRODUCT_ID}&priceId=${PRICE_ID}&${query}&quantity=1&bulk=false&cancelUrl=https%3A%2F%2Fwww.aihero.dev%2Fcohorts%2Ftest`,
				{ method: 'POST' },
			)

			const res = await postCheckoutThroughProductionWiring(req)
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

	it('control: applies an unexpired exclusive entitlement coupon for a signed-in buyer through production commercePricingHandlers', async () => {
		state.verifiedUserId = 'user-buyer-1'
		// Sale is over, but the buyer's exclusive entitlement coupon is still active.
		state.saleCouponExpires = new Date('2026-12-20T00:00:00.000Z')
		state.entitlementCouponExpires = new Date('2026-12-22T08:00:00.000Z')
		vi.setSystemTime(new Date('2026-12-21T08:00:01.000Z'))

		const req = new NextRequest(
			`https://www.aihero.dev/api/coursebuilder/checkout/stripe?productId=${PRODUCT_ID}&priceId=${PRICE_ID}&couponId=${ENTITLEMENT_MERCHANT_COUPON_ID}&usedCouponId=${ENTITLEMENT_SITE_COUPON_ID}&quantity=1&bulk=false&cancelUrl=https%3A%2F%2Fwww.aihero.dev%2Fcohorts%2Ftest`,
			{ method: 'POST' },
		)

		const res = await postCheckoutThroughProductionWiring(req)
		expect(res.status).toBe(302)
		const location = new URL(res.headers.get('location')!)
		expect(location.searchParams.get('checkoutUrl')).toBe(
			'https://checkout.stripe.test/c/pay/cs_test_checkout_1',
		)
		expect(location.searchParams.get('couponId')).toBe(
			ENTITLEMENT_MERCHANT_COUPON_ID,
		)
		expect(location.searchParams.get('usedCouponId')).toBe(
			ENTITLEMENT_SITE_COUPON_ID,
		)
		expect(stripeFakes.createPromotionCode).toHaveBeenCalledTimes(1)
		expect(stripeFakes.createPromotionCode).toHaveBeenCalledWith(
			expect.objectContaining({ coupon: STRIPE_CREDIT_COUPON_ID }),
		)
		expect(stripeFakes.createCheckoutSession).toHaveBeenCalledTimes(1)

		const sessionParams = stripeFakes.createCheckoutSession.mock.calls[0]![0]
		expect(sessionParams.discounts).toEqual([
			{ promotion_code: 'promo_test_credit' },
		])
		expect(sessionParams.metadata.expectedTotalCents).toBe(
			String(CREDIT_TOTAL_CENTS),
		)
		expect(sessionParams.metadata.subtotalCents).toBe(String(UNIT_AMOUNT_CENTS))
		expect(sessionParams.metadata.pricingCandidate).toBe('credit')
		expect(sessionParams.metadata.usedCouponId).toBe(ENTITLEMENT_SITE_COUPON_ID)
	})

	it('strips an expired exclusive entitlement coupon for a signed-in buyer through production commercePricingHandlers and charges full price', async () => {
		state.verifiedUserId = 'user-buyer-1'
		vi.setSystemTime(new Date('2026-12-21T08:00:01.000Z'))

		const req = new NextRequest(
			`https://www.aihero.dev/api/coursebuilder/checkout/stripe?productId=${PRODUCT_ID}&priceId=${PRICE_ID}&couponId=${ENTITLEMENT_MERCHANT_COUPON_ID}&usedCouponId=${ENTITLEMENT_SITE_COUPON_ID}&quantity=1&bulk=false&cancelUrl=https%3A%2F%2Fwww.aihero.dev%2Fcohorts%2Ftest`,
			{ method: 'POST' },
		)

		const res = await postCheckoutThroughProductionWiring(req)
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
		expect(sessionParams.metadata.pricingCandidate).toBe('base')
		expect(sessionParams.metadata.usedCouponId).toBeUndefined()
	})
})
