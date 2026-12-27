import { NextRequest } from 'next/server'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'
import { buildStripeCheckoutPath } from '@coursebuilder/commerce/build-stripe-checkout-path'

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
	entitlementCoupon: {} as Record<string, unknown>,
	hasCredit: true,
	/** The buyer also holds a second, equal credit. */
	secondCredit: false,
	secondCreditCents: undefined as number | undefined,
	quote: undefined as unknown,
	/** How many seats the page has chosen. */
	quantity: 1,
	saleCents: 15_000,
	/** A share of the price, for a percentage sale. */
	salePercent: 0,
	creditCents: 10_000,
	creditPercent: 0,
	creditType: 'special credit',
	country: undefined as string | undefined,
	verifiedUserId: undefined as string | undefined,
	/** Overrides on the fixture product: type, limit and enrollment dates. */
	product: {} as Record<string, unknown>,
	productFields: {} as Record<string, unknown>,
	bypassCoupon: {} as Record<string, unknown>,
	seatsTaken: vi.fn(async () => 0),
	logError: vi.fn(async () => undefined),
	/** What the signed-in buyer bought before. */
	owned: [] as Array<Record<string, unknown>>,
	/** What other people bought before. */
	others: [] as Array<Record<string, unknown>>,
	readOwned: vi.fn(),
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

	const currentProduct = () => ({
		...product,
		...state.product,
		fields: { ...product.fields, ...state.productFields },
	})

	const merchantCoupons: Record<string, any> = {
		'mc-bypass': {
			id: 'mc-bypass',
			identifier: 'stripe_coupon_bypass',
			merchantAccountId: 'ma-stripe-1',
			type: 'special',
			status: 1,
			percentageDiscount: 0,
			amountDiscount: 10_000,
		},
		'mc-sale-149': {
			id: 'mc-sale-149',
			identifier: 'stripe_coupon_150_off',
			merchantAccountId: 'ma-stripe-1',
			type: 'special',
			status: 1,
			get percentageDiscount() {
				return state.salePercent
			},
			get amountDiscount() {
				return state.saleCents
			},
		},
		'mc-credit-2': {
			id: 'mc-credit-2',
			identifier: 'stripe_coupon_credit_2',
			merchantAccountId: 'ma-stripe-1',
			type: 'special credit',
			status: 1,
			percentageDiscount: 0,
			get amountDiscount() {
				return state.secondCreditCents ?? state.creditCents
			},
		},
		'mc-credit-100': {
			id: 'mc-credit-100',
			identifier: 'stripe_coupon_credit',
			merchantAccountId: 'ma-stripe-1',
			get type() {
				return state.creditType
			},
			status: 1,
			get percentageDiscount() {
				return state.creditPercent
			},
			get amountDiscount() {
				return state.creditCents
			},
		},
	}

	const regionCoupon = async ({
		type,
		percentageDiscount,
	}: {
		type: string
		percentageDiscount: number
	}) => {
		if (type !== 'ppp' && type !== 'bulk') return null
		const id = `mc-${type}-${Math.round(percentageDiscount * 100)}`
		return (merchantCoupons[id] ??= {
			id,
			identifier: `stripe_${id}`,
			merchantAccountId: 'ma-stripe-1',
			type,
			status: 1,
			percentageDiscount,
			amountDiscount: null,
		})
	}

	const credit = () => ({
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
		...state.entitlementCoupon,
	})

	/** A smaller course that can be upgraded to this one. */
	const smallCourse = {
		...product,
		id: 'prod-small',
		price: {
			...product.price,
			id: 'price-small',
			productId: 'prod-small',
			unitAmount: 199,
		},
	}
	const ownsSmallCourse = () =>
		state.owned.some(({ productId }) => productId === 'prod-small')

	const buildSiteCoupons = (): Record<string, any> => ({
		'coupon-bypass': {
			id: 'coupon-bypass',
			code: null,
			merchantCouponId: 'mc-bypass',
			restrictedToProductId: 'prod-cohort-1',
			status: 1,
			default: false,
			expires: null,
			maxUses: 1,
			usedCount: 0,
			percentageDiscount: 0,
			amountDiscount: 10_000,
			fields: { bypassSoldOut: true },
			createdAt: new Date('2026-12-01T00:00:00.000Z'),
			...state.bypassCoupon,
		},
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
			percentageDiscount: state.salePercent,
			amountDiscount: state.saleCents,
			fields: {},
			createdAt: new Date('2026-12-01T00:00:00.000Z'),
		},
		'coupon-credit-100': credit(),
		'coupon-credit-2': {
			...credit(),
			id: 'coupon-credit-2',
			merchantCouponId: 'mc-credit-2',
		},
	})

	return {
		// Standard cohort product: authoritative hook returns null -> legacy path.
		authoritativePrice: async () => null,
		getProduct: async (id: string) =>
			id === 'prod-cohort-1'
				? currentProduct()
				: id === 'prod-small'
					? smallCourse
					: null,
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
		getMerchantCouponsForTypeAndPercent: async (
			input: Parameters<typeof regionCoupon>[0],
		) => {
			const found = await regionCoupon(input)
			return found ? [found] : []
		},
		getMerchantCouponForTypeAndPercent: regionCoupon,
		couponForIdOrCode: async ({ couponId }: { couponId?: string }) => {
			const row = couponId ? buildSiteCoupons()[couponId] : null
			return row && !row.teamSeats
				? { ...row, merchantCoupon: merchantCoupons[row.merchantCouponId] }
				: null
		},
		availableUpgradesForProduct: async (purchases: { productId: string }[]) =>
			purchases.some(({ productId }) => productId === 'prod-small')
				? [
						{
							upgradableFromId: 'prod-small',
							upgradableToId: 'prod-cohort-1',
							upgradableFrom: { id: 'prod-small' },
							upgradableTo: { id: 'prod-cohort-1' },
						},
					]
				: [],
		pricesOfPurchasesTowardOneBundle: async () =>
			ownsSmallCourse() ? [smallCourse.price] : [],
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
		getPurchasesForUser: async (userId?: string) => (userId ? state.owned : []),
		getPurchase: async (id: string) =>
			[...state.owned, ...state.others].find(
				(purchase) => purchase.id === id,
			) ?? null,
		getActiveUpgrade: async (id: string) =>
			[...state.owned, ...state.others].find(
				({ upgradedFromId, status }) =>
					upgradedFromId === id &&
					['Valid', 'Restricted'].includes(String(status)),
			) ?? null,
		getUpgradableProducts: async () => [],
		getEntitlementTypeByName: async (name: string) =>
			name === 'apply_special_credit'
				? { id: 'ent-type-special-credit' }
				: null,
		getEntitlementsForUser: async ({ userId }: { userId: string }) =>
			state.hasCredit && userId === 'user-buyer-1'
				? [
						'coupon-credit-100',
						...(state.secondCredit ? ['coupon-credit-2'] : []),
					].map((sourceId) => ({
						userId: 'user-buyer-1',
						sourceType: 'COUPON',
						sourceId,
						entitlementType: 'ent-type-special-credit',
						deletedAt: null,
						expiresAt: null,
					}))
				: [],
		getCouponWithBulkPurchases: async () => null,
		getTotalPurchasesForProduct: async () => 0,
	}
})

// The published module imports an extensionless sibling Vitest can't resolve.
vi.mock('@coursebuilder/commerce-next/coupons/coupon-context', async () => ({
	CouponContext: (await import('react')).createContext({}),
}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing-context', () => ({
	usePricing: () => ({
		formattedPrice: state.quote,
		status: 'success',
		product: { type: 'self-paced' },
		quantity: state.quantity,
		isTeamPurchaseActive: state.quantity > 1,
		options: {},
	}),
}))
vi.mock('next/headers', () => ({
	headers: vi.fn(
		async () =>
			new Headers(
				state.country ? { 'x-vercel-ip-country': state.country } : {},
			),
	),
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
			purchases: { findMany: state.readOwned },
			products: { findFirst: () => fakeDbAdapter.getProduct('prod-cohort-1') },
		},
	},
}))
vi.mock('@/db/schema', () => ({ purchases: {} }))
vi.mock('@/lib/seats-taken-query', async (importActual) => ({
	...(await importActual<typeof import('@/lib/seats-taken-query')>()),
	getSeatsTaken: state.seatsTaken,
}))
vi.mock('@/server/logger', () => ({
	log: {
		error: state.logError,
		warn: vi.fn(async () => undefined),
		info: vi.fn(async () => undefined),
		debug: vi.fn(async () => undefined),
	},
}))
vi.mock('@/lib/product-data.server', () => ({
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
	emailProvider: {
		id: 'postmark',
		name: 'Postmark',
		type: 'email',
		options: {},
	},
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
	const { default: StripeProvider } =
		await import('@coursebuilder/commerce/stripe-provider')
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
import { withClickedTotal } from '@/coursebuilder/clicked-total'
import { commercePricingHandlers } from '@/coursebuilder/course-builder-config'
import { protectCommerceRequest } from '@/coursebuilder/protect-commerce-request'
import { stopIfPriceWentUp } from '@/lib/checkout-quoted-total'

async function postCheckoutThroughProductionWiring(request: NextRequest) {
	const { request: protectedRequest } = await protectCommerceRequest(request)
	if (protectedRequest instanceof Response) return protectedRequest
	return withClickedTotal(protectedRequest, () =>
		(commercePricingHandlers.POST as (req: NextRequest) => Promise<Response>)(
			protectedRequest,
		),
	)
}

describe('server checkout path (production commercePricingHandlers wiring) rejects expired coupon IDs', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.useFakeTimers()
		state.verifiedUserId = undefined
		state.product = {}
		state.productFields = {}
		state.bypassCoupon = {}
		state.entitlementCoupon = {}
		state.hasCredit = true
		state.saleCents = 15_000
		state.salePercent = 0
		state.creditCents = 10_000
		state.creditPercent = 0
		state.creditType = 'special credit'
		state.secondCredit = false
		state.secondCreditCents = undefined
		state.country = undefined
		state.seatsTaken.mockResolvedValue(0)
		state.owned = []
		state.others = []
		state.readOwned.mockImplementation(async () =>
			state.owned.filter(({ productId }) => productId === PRODUCT_ID),
		)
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
		stripeFakes.createCheckoutSession.mockImplementation(
			async (params: any) => {
				stopIfPriceWentUp(params.metadata)
				const subtotalCents =
					UNIT_AMOUNT_CENTS * (params.line_items?.[0]?.quantity ?? 1)
				const hasDiscount =
					Array.isArray(params.discounts) && params.discounts.length > 0
				const discountCents = hasDiscount
					? subtotalCents - Number(params.metadata.expectedTotalCents)
					: 0
				return {
					id: 'cs_test_checkout_1',
					url: 'https://checkout.stripe.test/c/pay/cs_test_checkout_1',
					status: 'open',
					amount_subtotal: subtotalCents,
					total_details: { amount_discount: discountCents },
					metadata: params.metadata,
				}
			},
		)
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

	describe('a credit the buyer holds, with no coupon in the request', () => {
		const NOW = new Date('2026-12-21T07:00:00.000Z')
		const STACKABLE = { fields: { stackable: true } }
		const OFF = { status: 0 }

		it.each([
			['an exclusive credit', {}, 0, CREDIT_TOTAL_CENTS],
			['a stackable credit', STACKABLE, 0, CREDIT_TOTAL_CENTS],
			[
				'a stackable credit worth more than the sale',
				STACKABLE,
				5_000,
				CREDIT_TOTAL_CENTS,
			],
			[
				'no exclusive credit once it is switched off',
				OFF,
				0,
				UNIT_AMOUNT_CENTS,
			],
			[
				'no stackable credit once it is switched off',
				{ ...STACKABLE, ...OFF },
				0,
				UNIT_AMOUNT_CENTS,
			],
			[
				'no credit marked as a site default once it is switched off',
				{ ...STACKABLE, ...OFF, default: true },
				0,
				UNIT_AMOUNT_CENTS,
			],
			[
				'only the sale once a stackable credit is switched off',
				{ ...STACKABLE, ...OFF },
				5_000,
				24_900,
			],
		])('takes off %s', async (_, credit, saleCents, totalCents) => {
			vi.setSystemTime(NOW)
			state.verifiedUserId = 'user-buyer-1'
			state.entitlementCoupon = credit
			state.saleCents = saleCents
			if (!saleCents)
				state.saleCouponExpires = new Date('2026-12-20T00:00:00.000Z')

			const response = await postCheckoutThroughProductionWiring(
				new NextRequest(
					`https://www.aihero.dev/api/coursebuilder/checkout/stripe?productId=${PRODUCT_ID}&priceId=${PRICE_ID}&quantity=1&bulk=false&cancelUrl=https%3A%2F%2Fwww.aihero.dev%2F`,
					{ method: 'POST' },
				),
			)

			expect(response.status).toBe(302)
			expect(stripeFakes.createCheckoutSession).toHaveBeenCalledOnce()
			const session = stripeFakes.createCheckoutSession.mock.calls[0]![0]
			expect(session.metadata.expectedTotalCents).toBe(String(totalCents))
		})
	})

	describe('the page price and the checkout price', () => {
		const SITE = 'https://www.aihero.dev'
		const post = (path: string, body?: unknown) =>
			postCheckoutThroughProductionWiring(
				new NextRequest(`${SITE}${path}`, {
					method: 'POST',
					headers: {
						...(state.country ? { 'x-vercel-ip-country': state.country } : {}),
						...(body ? { 'content-type': 'application/json' } : {}),
					},
					...(body ? { body: JSON.stringify(body) } : {}),
				}),
			)
		const pagePrice = async (merchantCoupon?: unknown) => {
			const response = await post('/api/coursebuilder/prices-formatted', {
				productId: PRODUCT_ID,
				quantity: 1,
				merchantCoupon,
				autoApplyPPP: false,
			})
			expect(response.status).toBe(200)
			return response.json()
		}
		const charge = async (coupons: Record<string, string | undefined>) => {
			const query = new URLSearchParams({
				productId: PRODUCT_ID,
				priceId: PRICE_ID,
				quantity: '1',
				bulk: 'false',
				cancelUrl: SITE,
			})
			for (const [name, value] of Object.entries(coupons))
				if (value) query.set(name, value)
			const response = await post(`/api/coursebuilder/checkout/stripe?${query}`)
			expect(response.headers.get('location')).toContain('checkout.stripe.test')
			return stripeFakes.createCheckoutSession.mock.calls.at(-1)![0].metadata
		}
		const buyFrom = (page: any) =>
			charge({
				couponId: page.appliedMerchantCoupon?.id,
				usedCouponId: page.usedCouponId,
				shownTotalCents: String(Math.round(page.calculatedPrice * 100)),
			})
		const noSale = () => {
			state.saleCouponExpires = new Date('2026-12-20T00:00:00.000Z')
		}

		beforeEach(() => {
			vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
			state.verifiedUserId = 'user-buyer-1'
			state.entitlementCoupon = { maxUses: -1, fields: { stackable: true } }
		})

		it.each([
			['no sale', 0, 19_900],
			['a sale smaller than the credit', 5_000, 19_900],
			['a sale the same size as the credit', 10_000, 19_900],
			['a sale bigger than the credit', 15_000, 14_900],
		])('match for a stackable credit with %s', async (_, sale, totalCents) => {
			state.saleCents = sale
			if (!sale) noSale()
			const page = await pagePrice()
			expect(page.calculatedPrice).toBe(totalCents / 100)
			expect((await buyFrom(page)).expectedTotalCents).toBe(String(totalCents))
		})

		it.each([
			['its merchant coupon', { couponId: ENTITLEMENT_MERCHANT_COUPON_ID }],
			['its own id', { usedCouponId: ENTITLEMENT_SITE_COUPON_ID }],
			[
				'both',
				{
					couponId: ENTITLEMENT_MERCHANT_COUPON_ID,
					usedCouponId: ENTITLEMENT_SITE_COUPON_ID,
				},
			],
		])(
			'price a credit from the account when the coupon asked for is %s',
			async (_, coupons) => {
				noSale()
				const session = await charge(coupons)
				expect(session.expectedTotalCents).toBe('19900')
				expect(session.usedEntitlementCouponIds).toBe(
					ENTITLEMENT_SITE_COUPON_ID,
				)

				state.saleCouponExpires = new Date('2026-12-22T00:00:00.000Z')
				state.saleCents = 5_000
				expect((await charge(coupons)).expectedTotalCents).toBe('19900')

				// The bigger sale still wins over the credit the link names.
				state.saleCents = 15_000
				expect((await charge(coupons)).expectedTotalCents).toBe('14900')

				// A percentage sale comes off first, then the credit.
				state.saleCents = 0
				state.salePercent = 0.1
				expect((await charge(coupons)).expectedTotalCents).toBe('16910')
			},
		)

		it.each([
			['stackable', { stackable: true }],
			['exclusive', { exclusive: true }],
			['link-only', {}],
		])('leave the credit alone for one team seat (%s)', async (_, fields) => {
			noSale()
			state.entitlementCoupon = { maxUses: -1, fields }
			for (const named of [
				{},
				{
					merchantCoupon: { id: ENTITLEMENT_MERCHANT_COUPON_ID },
					couponId: ENTITLEMENT_SITE_COUPON_ID,
				},
			]) {
				const page = await post('/api/coursebuilder/prices-formatted', {
					productId: PRODUCT_ID,
					quantity: 1,
					bulk: true,
					autoApplyPPP: false,
					...named,
				})
				expect((await page.json()).calculatedPrice).toBe(299)
			}
			for (const coupons of [
				{},
				{
					couponId: ENTITLEMENT_MERCHANT_COUPON_ID,
					usedCouponId: ENTITLEMENT_SITE_COUPON_ID,
				},
			]) {
				const session = await charge({ bulk: 'true', ...coupons })
				expect(session.expectedTotalCents).toBe('29900')
				expect(session.usedEntitlementCouponIds).toBeFalsy()
			}
		})

		it.each([0, 0.25])(
			'price one team seat in a sale like anybody else (%s)',
			async (percent) => {
				state.saleCents = percent ? 0 : 5_000
				state.salePercent = percent
				state.entitlementCoupon = { maxUses: -1, fields: { exclusive: true } }
				const totalCents = percent ? 22_425 : 24_900
				for (const couponId of [undefined, ENTITLEMENT_SITE_COUPON_ID]) {
					const response = await post('/api/coursebuilder/prices-formatted', {
						productId: PRODUCT_ID,
						quantity: 1,
						bulk: true,
						autoApplyPPP: false,
						couponId,
					})
					const page = await response.json()
					expect(page.calculatedPrice).toBe(totalCents / 100)
					const session = await charge({
						bulk: 'true',
						couponId: page.appliedMerchantCoupon?.id,
						usedCouponId: page.usedCouponId,
					})
					expect(session.expectedTotalCents).toBe(String(totalCents))
					expect(session.usedEntitlementCouponIds).toBeFalsy()
				}
			},
		)

		it('use an exclusive credit its link names, even in a bigger sale', async () => {
			state.entitlementCoupon = { maxUses: -1, fields: { exclusive: true } }
			expect((await buyFrom(await pagePrice())).expectedTotalCents).toBe(
				'14900',
			)
			const session = await charge({
				couponId: ENTITLEMENT_MERCHANT_COUPON_ID,
				usedCouponId: ENTITLEMENT_SITE_COUPON_ID,
			})
			expect(session.expectedTotalCents).toBe('19900')
			expect(session.usedEntitlementCouponIds).toBe(ENTITLEMENT_SITE_COUPON_ID)
		})

		it('take off a held credit that only works from its link', async () => {
			noSale()
			state.entitlementCoupon = { maxUses: -1, fields: {} }
			expect((await charge({})).expectedTotalCents).toBe('29900')
			const session = await charge({
				couponId: ENTITLEMENT_MERCHANT_COUPON_ID,
				usedCouponId: ENTITLEMENT_SITE_COUPON_ID,
			})
			expect(session.expectedTotalCents).toBe('19900')
		})

		it('count another coupon that shares the merchant coupon as its own', async () => {
			noSale()
			state.entitlementCoupon.merchantCouponId = 'mc-bypass'
			const session = await charge({
				couponId: 'mc-bypass',
				usedCouponId: 'coupon-bypass',
			})
			expect(session.expectedTotalCents).toBe('9900')
		})

		it.each([
			['fits, and come off after it', 5_000, 3_970, ENTITLEMENT_SITE_COUPON_ID],
			['does not fit, and stay on the account', 10_000, 8_970, undefined],
		])(
			"match when a credit on top of the region's price %s",
			async (_, credit, totalCents, creditTaken) => {
				noSale()
				state.country = 'TR'
				state.creditCents = credit
				const region = (await pagePrice()).availableCoupons.find(
					(coupon: any) => coupon?.type === 'ppp',
				)
				const page = await pagePrice(region)
				expect(Math.round(page.calculatedPrice * 100)).toBe(totalCents)
				const session = await buyFrom(page)
				expect(session.expectedTotalCents).toBe(String(totalCents))
				expect(session.usedEntitlementCouponIds).toBe(creditTaken)
			},
		)

		it.each([
			['full price', 'US', false, {}],
			['a sale', 'US', true, {}],
			['full price, where there is a regional one', 'TR', false, {}],
			['a sale, where there is a regional price', 'TR', true, {}],
			["the region's price", 'TR', false, { region: true }],
			["the region's price in a sale", 'TR', true, { region: true }],
			['a link coupon', 'US', false, { couponId: 'coupon-bypass' }],
			['a link coupon in a sale', 'US', true, { couponId: 'coupon-bypass' }],
		])(
			'match what is remembered through sign-in for %s',
			async (_, country, sale, { region, couponId }: any) => {
				state.verifiedUserId = undefined
				state.country = country
				state.bypassCoupon = {}
				state.saleCents = 5_000
				if (!sale) noSale()
				let page = await pagePrice()
				if (region)
					page = await pagePrice(
						page.availableCoupons.find((c: any) => c?.type === 'ppp'),
					)
				if (couponId) {
					const response = await post('/api/coursebuilder/prices-formatted', {
						productId: PRODUCT_ID,
						quantity: 1,
						couponId,
						autoApplyPPP: false,
					})
					page = await response.json()
				}
				expect(page.appliedMerchantCoupon?.type === 'ppp').toBe(Boolean(region))
				const { quoteBeforeSignIn } = await import('@/lib/checkout-login-quote')
				const cents = await quoteBeforeSignIn({
					productId: PRODUCT_ID,
					quantity: 1,
					country,
					couponId: page.appliedMerchantCoupon?.id,
					usedCouponId: page.usedCouponId,
				})
				expect(cents).toBe(Math.round(page.calculatedPrice * 100))
				expect((await buyFrom(page)).expectedTotalCents).toBe(String(cents))
			},
		)

		describe('when the order costs more than the page showed', () => {
			/** Presses a buy button. Returns where the buyer ends up. */
			const press = async (page: any) => {
				const response = await post(
					buildStripeCheckoutPath({
						productId: PRODUCT_ID,
						priceId: PRICE_ID,
						bulk: page.quantity > 1,
						quantity: page.quantity,
						couponId: page.appliedMerchantCoupon?.id,
						usedCouponId: page.usedCouponId,
						cancelUrl: `${SITE}/cohorts/test`,
						shownTotal: page.calculatedPrice,
					}),
				)
				return new URL(response.headers.get('location')!)
			}
			// Cohort buyers sign in on their way to Stripe.
			const started = (url: URL) => url.href.includes('checkout.stripe.test')
			const wentUp = (url: URL) =>
				url.origin === SITE &&
				url.pathname === '/subscribe/price-went-up' &&
				Object.fromEntries(url.searchParams)
			const from = `${SITE}/cohorts/test`

			it.each(['', 'user-buyer-1'])(
				'says so when a sale ended (signed in: "%s")',
				async (userId) => {
					state.verifiedUserId = userId || undefined
					state.hasCredit = false
					state.saleCents = 0
					state.salePercent = 0.2
					const page = await pagePrice()
					expect(page.calculatedPrice).toBe(239.2)
					expect(started(await press(page))).toBe(true)

					noSale()
					expect(wentUp(await press(page))).toEqual({
						shownTotalCents: '23920',
						totalCents: '29900',
						cancelUrl: from,
					})
				},
			)

			it.each([
				[3, '74700'],
				[4, null],
			])(
				'hears the total of 3 seats from the page when it has %s chosen',
				(quantity, total) => {
					state.quantity = quantity
					state.quote = { id: PRODUCT_ID, quantity: 3, calculatedPrice: 747 }
					const [, action] = renderToStaticMarkup(
						createElement(Pricing.Product, null, 'Buy'),
					).match(/action="([^"]+)"/)!
					state.quantity = 1
					const query = new URL(action!.replaceAll('&amp;', '&'), SITE)
						.searchParams
					expect(query.get('productId')).toBe(PRODUCT_ID)
					expect(query.get('shownTotalCents')).toBe(total)
				},
			)

			it.each([
				['is used up', { usedCount: 1 }],
				['cannot be checked', { teamSeats: true }],
			])('says so when a code %s', async (_, coupon) => {
				state.verifiedUserId = undefined
				noSale()
				const response = await post('/api/coursebuilder/prices-formatted', {
					productId: PRODUCT_ID,
					quantity: 1,
					couponId: 'coupon-bypass',
					autoApplyPPP: false,
				})
				const page = await response.json()
				expect(page.calculatedPrice).toBe(199)
				state.bypassCoupon = coupon
				expect(wentUp(await press(page))).toMatchObject({
					shownTotalCents: '19900',
					totalCents: '29900',
				})
			})

			it('compares the whole order for several seats', async () => {
				state.saleCents = 5_000
				const response = await post('/api/coursebuilder/prices-formatted', {
					productId: PRODUCT_ID,
					quantity: 3,
					bulk: true,
					autoApplyPPP: false,
				})
				const page = await response.json()
				expect(page.calculatedPrice).toBe(747)
				expect(started(await press(page))).toBe(true)
				noSale()
				expect(wentUp(await press(page))).toMatchObject({
					shownTotalCents: '74700',
					totalCents: '89700',
				})
			})

			it('goes straight on when it costs less', async () => {
				state.verifiedUserId = undefined
				noSale()
				const page = await pagePrice()
				expect(page.calculatedPrice).toBe(299)
				state.saleCouponExpires = new Date('2026-12-22T00:00:00.000Z')
				expect(started(await press(page))).toBe(true)
			})

			it.each([undefined, null])(
				'goes on as before when the page shows no price (%s)',
				async (calculatedPrice) => {
					state.hasCredit = false
					const page = await pagePrice()
					noSale()
					expect(started(await press({ ...page, calculatedPrice }))).toBe(true)
				},
			)
		})

		it('remember no price for an upgrade, or one that cannot be told', async () => {
			const { quoteBeforeSignIn } = await import('@/lib/checkout-login-quote')
			const order = { productId: PRODUCT_ID, quantity: 1, country: 'US' }
			expect(
				await quoteBeforeSignIn({ ...order, upgradeFromPurchaseId: 'mine' }),
			).toBeUndefined()
			expect(
				await quoteBeforeSignIn({ ...order, productId: 'nothing' }),
			).toBeUndefined()
		})

		it.each([
			['this product', PRODUCT_ID, 19_900],
			['another product', 'prod-other', 24_900],
			['any product', null, 19_900],
		])(
			'match when a sale is on and the link has a bigger coupon for %s',
			async (_, restrictedToProductId, totalCents) => {
				state.verifiedUserId = undefined
				state.saleCents = 5_000
				state.bypassCoupon = { restrictedToProductId }
				const response = await post('/api/coursebuilder/prices-formatted', {
					productId: PRODUCT_ID,
					quantity: 1,
					couponId: 'coupon-bypass',
					autoApplyPPP: false,
				})
				const page = await response.json()
				expect(page.calculatedPrice).toBe(totalCents / 100)
				expect((await buyFrom(page)).expectedTotalCents).toBe(
					String(totalCents),
				)
				const named = await charge({
					couponId: 'mc-bypass',
					usedCouponId: 'coupon-bypass',
				})
				expect(named.expectedTotalCents).toBe(String(totalCents))
			},
		)

		it("still refuse a credit worth more than the price outside a region's price", async () => {
			noSale()
			state.creditCents = 30_000
			const response = await post('/api/coursebuilder/prices-formatted', {
				productId: PRODUCT_ID,
				quantity: 1,
				autoApplyPPP: false,
			})
			expect(response.status).toBe(400)
		})
	})

	describe('somebody who already has the product', () => {
		const SITE = 'https://www.aihero.dev'
		const MINE = { upgradeFromPurchaseId: 'mine' }
		const OWNED = `/subscribe/already-own?product=${PRODUCT_ID}`
		const own = (status: string, more: Record<string, unknown> = {}) => ({
			id: `purchase-${state.owned.length}`,
			userId: 'user-buyer-1',
			productId: PRODUCT_ID,
			status,
			totalAmount: 299,
			bulkCouponId: null,
			createdAt: new Date('2026-12-02T00:00:00.000Z'),
			fields: {},
			...more,
		})
		const post = (path: string, body?: unknown) =>
			postCheckoutThroughProductionWiring(
				new NextRequest(`${SITE}${path}`, {
					method: 'POST',
					headers: {
						...(state.country ? { 'x-vercel-ip-country': state.country } : {}),
						...(body ? { 'content-type': 'application/json' } : {}),
					},
					...(body ? { body: JSON.stringify(body) } : {}),
				}),
			)
		const pagePrice = async (
			bulk = false,
			quantity = 1,
			couponId?: string,
			upgradeFromPurchaseId?: string,
		) =>
			(
				await post('/api/coursebuilder/prices-formatted', {
					productId: PRODUCT_ID,
					quantity,
					autoApplyPPP: false,
					bulk,
					couponId,
					upgradeFromPurchaseId,
				})
			).json()
		const buy = async (more: Record<string, string | undefined> = {}) => {
			const said = Object.entries({
				productId: PRODUCT_ID,
				priceId: PRICE_ID,
				quantity: '1',
				bulk: 'false',
				cancelUrl: SITE,
				...more,
			}).filter((entry): entry is [string, string] => entry[1] !== undefined)
			const response = await post(
				`/api/coursebuilder/checkout/stripe?${new URLSearchParams(said)}`,
			)
			const session = stripeFakes.createCheckoutSession.mock.calls[0]?.[0]
			const location = new URL(response.headers.get('location')!)
			return session ?? location.pathname + location.search
		}
		beforeEach(() => {
			vi.setSystemTime(new Date('2026-12-22T00:00:00.000Z'))
			state.verifiedUserId = 'user-buyer-1'
			state.entitlementCoupon = { status: 0 }
			state.product = { type: 'self-paced' }
		})

		it.each([
			['self-paced', 'Valid', {}],
			['self-paced', 'Restricted', {}],
			['self-paced', 'Valid', { totalAmount: 0, redeemedBulkCouponId: 'team' }],
			['cohort', 'Valid', {}],
			['cohort-archive', 'Valid', {}],
			['live', 'Valid', {}],
			['source-code-access', 'Valid', {}],
		])('is not charged again (%s, %s, %o)', async (type, status, more) => {
			state.product = { type }
			state.owned = [own(status, more)]
			expect(await buy()).toBe(OWNED)
			expect(stripeFakes.createCheckoutSession).not.toHaveBeenCalled()
		})

		it.each([
			['refunded', 'Refunded', {}],
			['moved away', 'Transferred', {}],
			['bought for a team', 'Valid', { bulkCouponId: 'team' }],
			['of another product', 'Valid', { productId: 'product-other' }],
		])('may buy when the earlier purchase was %s', async (_, status, more) => {
			state.owned = [own(status, more)]
			expect((await buy()).metadata.expectedTotalCents).toBe('29900')
		})

		it('may subscribe again', async () => {
			state.product = { type: 'membership' }
			state.owned = [own('Valid')]
			expect(await buy()).not.toBe(OWNED)
		})

		it('may buy signed out: checkout cannot know, and must not say', async () => {
			state.owned = [own('Valid')]
			state.verifiedUserId = undefined
			expect((await buy()).metadata.expectedTotalCents).toBe('29900')
			expect(state.readOwned).not.toHaveBeenCalled()
		})

		it('may buy when the purchases cannot be read, and that is logged', async () => {
			state.readOwned.mockRejectedValueOnce(new Error('no database'))
			expect((await buy()).metadata.expectedTotalCents).toBe('29900')
			expect(state.logError).toHaveBeenCalledWith(
				'checkout.owned_places_unreadable',
				expect.objectContaining({ userId: 'user-buyer-1' }),
			)
		})

		it.each([
			['the page says it is their own', '1', 'false', { bulk: 'false' }],
			['the page says it is for a team', '1', 'true', { bulk: 'true' }],
			[
				'the page does not say',
				'1',
				undefined,
				{ bulk: 'false', bulkNotStated: 'true' },
			],
			['they take more seats', '3', 'false', { bulk: 'true' }],
		])(
			'tells Stripe who the order is for when %s',
			async (_, quantity, bulk, said) => {
				const { metadata } = await buy({ quantity, bulk })
				expect({
					bulk: metadata.bulk,
					...(metadata.bulkNotStated && {
						bulkNotStated: metadata.bulkNotStated,
					}),
				}).toEqual(said)
			},
		)

		it.each([
			['Valid', '1'],
			['Restricted', '1'],
			['Valid', '3'],
			['Restricted', '3'],
		])('may buy team seats (%s, %s seats)', async (status, quantity) => {
			state.country = 'IN'
			state.owned = [own(status, { id: 'mine', totalAmount: 74.75 })]
			// The page names the regional purchase even while it sells team seats.
			const session = await buy({
				quantity,
				bulk: 'true',
				upgradeFromPurchaseId: 'mine',
			})
			const { metadata } = session
			expect(metadata.bulk).toBe('true')
			expect(metadata.expectedTotalCents).toBe(String(29900 * Number(quantity)))
			expect(metadata.upgradedFromPurchaseId).toBeUndefined()
			expect(metadata.appliedPPPStripeCouponId).toBeUndefined()
		})

		describe('the regional price on the page', () => {
			const regional = async (merchantCoupon?: unknown) => {
				const response = await post('/api/coursebuilder/prices-formatted', {
					productId: PRODUCT_ID,
					quantity: 1,
					autoApplyPPP: false,
					merchantCoupon,
				})
				const { availableCoupons, calculatedPrice } = await response.json()
				return {
					offered: availableCoupons.map(
						(coupon: { percentageDiscount: number }) =>
							coupon.percentageDiscount,
					),
					calculatedPrice,
				}
			}
			beforeEach(() => {
				state.country = 'IN'
			})

			it('is not offered to somebody who can lift the limit', async () => {
				state.owned = [own('Restricted', { totalAmount: 74.75 })]
				const page = { offered: [], calculatedPrice: 224.25 }
				expect(await regional()).toEqual(page)
				// A page opened before that still names the regional coupon.
				const coupon = await fakeDbAdapter.getMerchantCouponForTypeAndPercent({
					type: 'ppp',
					percentageDiscount: 0.75,
				})
				expect(await regional(coupon)).toEqual(page)
			})

			it.each([
				['nothing', () => [], 299],
				[
					'another course at a regional price',
					() => [
						own('Restricted', {
							id: 'small',
							productId: 'prod-small',
							totalAmount: 49.75,
						}),
					],
					249.25,
				],
			])(
				'is still offered to somebody who owns %s',
				async (_, owned, calculatedPrice) => {
					state.owned = owned()
					expect(await regional()).toEqual({ offered: [0.75], calculatedPrice })
				},
			)
		})

		it('is quoted the team price for one team seat', async () => {
			state.country = 'IN'
			state.owned = [own('Restricted', { totalAmount: 74.75 })]
			expect((await pagePrice(true)).calculatedPrice).toBe(299)
			expect((await pagePrice(false)).calculatedPrice).toBe(224.25)
		})

		it('is quoted no credit on several seats, even when the page does not say who they are for', async () => {
			state.country = 'IN'
			state.owned = [own('Restricted', { totalAmount: 74.75 })]
			const quote = await pagePrice(false, 3)
			expect(quote.calculatedPrice).toBe(897)
			expect(quote.upgradeFromPurchaseId).toBeUndefined()
		})

		it.each([
			['IN', 74.75, 224.25],
			['BH', 149.5, 149.5],
			['CZ', 179.4, 119.6],
		])(
			'pays the rest for full access, as the page says (%s)',
			async (country, paid, rest) => {
				state.country = country
				state.owned = [own('Restricted', { id: 'mine', totalAmount: paid })]
				const quote = await pagePrice()
				expect(quote).toMatchObject({
					calculatedPrice: rest,
					upgradeFromPurchaseId: 'mine',
				})
				const { metadata } = await buy({ upgradeFromPurchaseId: 'mine' })
				expect(metadata).toMatchObject({
					expectedTotalCents: String(Math.round(rest * 100)),
					upgradedFromPurchaseId: 'mine',
					country: 'US',
				})
				// This is what would make the new purchase regional.
				expect(metadata.appliedPPPStripeCouponId).toBeUndefined()
			},
		)

		describe('what a regional place takes off full access', () => {
			/** Opens the page, from a credit's link if given, and buys what it shows. */
			const order = async (link?: string) => {
				const quote = await pagePrice(false, 1, link)
				const { metadata } = await buy({
					upgradeFromPurchaseId: quote.upgradeFromPurchaseId,
					couponId: quote.appliedMerchantCoupon?.id,
					usedCouponId: quote.usedCouponId,
				})
				expect(metadata.expectedTotalCents).toBe(
					String(Math.round(quote.calculatedPrice * 100)),
				)
				expect(metadata.upgradedFromPurchaseId).toBe('mine')
				return quote.calculatedPrice
			}
			const creditMarked = () =>
				stripeFakes.createCheckoutSession.mock.calls[0]![0].metadata
					.usedEntitlementCouponIds
			const mine = (more = {}) =>
				own('Restricted', { id: 'mine', totalAmount: 149.5, ...more })
			const upgradeOfMine = (status: string, more = {}) =>
				own(status, { id: 'upgrade', upgradedFromId: 'mine', ...more })
			const theirs = { userId: 'user-other-1' }
			beforeEach(() => {
				state.country = 'BH'
			})

			it.each(['Valid', 'Restricted'])(
				'is nothing while a %s upgrade of it is with somebody else',
				async (status) => {
					state.owned = [mine()]
					state.others = [upgradeOfMine(status, theirs)]
					expect(await order()).toBe(299)
				},
			)

			it('is nothing then during a sale too, and the sale still counts', async () => {
				vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
				state.saleCents = 5_000
				state.owned = [mine()]
				state.others = [upgradeOfMine('Valid', theirs)]
				expect(await order()).toBe(249)
			})

			it('is nothing then with a credit too, and the credit still counts', async () => {
				state.entitlementCoupon = { expires: null }
				state.owned = [mine()]
				state.others = [upgradeOfMine('Valid', theirs)]
				expect(await order()).toBe(199)
			})

			it('is nothing then with a sale and a credit together, and both still count', async () => {
				vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
				state.saleCents = 5_000
				state.entitlementCoupon = { fields: { stackable: true } }
				state.owned = [mine()]
				state.others = [upgradeOfMine('Valid', theirs)]
				expect(await order()).toBe(149)
			})

			// What they paid, a sale in cents or a share, and the total in cents.
			describe.each([
				['the account', { couponId: undefined, usedCouponId: undefined }],
				[
					'a link that names it',
					{
						couponId: ENTITLEMENT_MERCHANT_COUPON_ID,
						usedCouponId: ENTITLEMENT_SITE_COUPON_ID,
					},
				],
			])('with a $100 credit from %s', (_, link) => {
				it.each([
					['comes off when it fits', 149.5, 0, 4_950, true],
					['comes off down to the last dollar', 198, 0, 100, true],
					['stays when nothing would be left to pay', 199, 0, 10_000, false],
					['stays when it is more than what is left', 200, 0, 9_900, false],
					['stays when a sale leaves too little', 149.5, 5_000, 14_950, false],
					['stays when half price does', 149.5, 0.5, 7_475, false],
				])('the credit %s', async (_, totalAmount, sale, totalCents, taken) => {
					vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
					state.entitlementCoupon = {
						maxUses: -1,
						fields: { stackable: true },
					}
					state.saleCouponExpires = new Date(
						sale ? '2026-12-22T00:00:00.000Z' : '2026-12-20T00:00:00.000Z',
					)
					state.saleCents = sale > 1 ? sale : 0
					state.salePercent = sale > 1 ? 0 : sale
					state.owned = [mine({ totalAmount })]

					const response = await post('/api/coursebuilder/prices-formatted', {
						productId: PRODUCT_ID,
						quantity: 1,
						autoApplyPPP: false,
						couponId: link.usedCouponId,
					})
					const quote = await response.json()
					expect(Math.round(quote.calculatedPrice * 100)).toBe(totalCents)
					expect(
						(quote.stackableDiscounts ?? []).some(
							({ source }: { source: string }) => source === 'entitlement',
						),
					).toBe(taken)
					state.quote = quote
					const drawn = renderToStaticMarkup(createElement(Pricing.Price))
					expect(drawn).toContain(`$${Math.floor(totalCents / 100)}`)
					expect(drawn.includes('special credit')).toBe(taken)
					const { metadata } = await buy({
						upgradeFromPurchaseId: quote.upgradeFromPurchaseId,
						couponId: link.couponId ?? quote.appliedMerchantCoupon?.id,
						usedCouponId: link.usedCouponId ?? quote.usedCouponId,
					})
					expect(metadata.expectedTotalCents).toBe(String(totalCents))
					expect(metadata.upgradedFromPurchaseId).toBe('mine')
					expect(metadata.usedEntitlementCouponIds || undefined).toBe(
						taken ? ENTITLEMENT_SITE_COUPON_ID : undefined,
					)
					if (taken) return
					// A credit that stays leaves the price of somebody without one.
					state.hasCredit = false
					expect((await pagePrice()).calculatedPrice * 100).toBe(totalCents)
				})
			})

			describe.each([
				['switched off', { status: 0 }],
				[
					'for another product',
					{
						maxUses: -1,
						restrictedToProductId: 'prod-other',
						fields: { stackable: true },
					},
				],
				['exclusive', { maxUses: -1, fields: { exclusive: true } }],
			])('during a sale, with a credit that is %s', (_, credit) => {
				it.each([
					[149.5, 15_000, 14_900],
					[149.5, 0.5, 7_475],
					[280, 15_000, 1_900],
					[280, 0.5, 950],
				])(
					'paid %s, sale %s: the price of somebody without a credit',
					async (totalAmount, sale, totalCents) => {
						vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
						state.saleCents = sale > 1 ? sale : 0
						state.salePercent = sale > 1 ? 0 : sale
						state.entitlementCoupon = credit
						state.owned = [mine({ totalAmount })]
						const quote = await pagePrice()
						expect(Math.round(quote.calculatedPrice * 100)).toBe(totalCents)
						const { metadata } = await buy({
							upgradeFromPurchaseId: quote.upgradeFromPurchaseId,
							couponId: quote.appliedMerchantCoupon?.id,
							usedCouponId: quote.usedCouponId,
						})
						expect(metadata.expectedTotalCents).toBe(String(totalCents))
						expect(metadata.usedEntitlementCouponIds).toBeFalsy()
						state.hasCredit = false
						expect((await pagePrice()).calculatedPrice).toBe(
							quote.calculatedPrice,
						)
					},
				)
			})

			it.each([
				['is used when it beats what they paid', 50, 0, 19_900, true],
				['stays when they paid the same', 100, 0, 19_900, false],
				['stays when they paid more', 149.5, 0, 14_950, false],
				['stays in a sale worth less', 149.5, 5_000, 14_950, false],
				['stays in a 25% sale, which counts', 149.5, 0.25, 11_212, false],
				[
					'stays when it is bigger, but a sale is better',
					74.75,
					0.25,
					16_819,
					false,
				],
				['stays when a sale is 6 cents better', 53.4, 0.19, 19_894, false],
				['stays when what they paid is a cent more', 100.01, 0, 19_899, false],
				['is used when it is 10 cents better', 99.9, 0, 19_900, true],
				['is used when it beats a sale too', 50, 0.1, 19_900, true],
				['is used when it beats a fixed sale too', 50, 5_000, 19_900, true],
			])(
				'an exclusive $100 credit %s',
				async (_, totalAmount, sale, totalCents, taken) => {
					vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
					state.saleCouponExpires = new Date(
						sale ? '2026-12-22T00:00:00.000Z' : '2026-12-20T00:00:00.000Z',
					)
					state.saleCents = sale > 1 ? sale : 0
					state.salePercent = sale > 1 ? 0 : sale
					state.entitlementCoupon = { maxUses: -1, fields: { exclusive: true } }
					state.owned = [mine({ totalAmount })]
					for (const link of [undefined, ENTITLEMENT_SITE_COUPON_ID]) {
						expect(Math.round((await order(link)) * 100)).toBe(totalCents)
						expect(creditMarked() || undefined).toBe(
							taken ? ENTITLEMENT_SITE_COUPON_ID : undefined,
						)
						stripeFakes.createCheckoutSession.mockClear()
					}

					// The same when the address names the credit itself.
					const named = await buy({
						upgradeFromPurchaseId: 'mine',
						usedCouponId: ENTITLEMENT_SITE_COUPON_ID,
					})
					expect(named.metadata.expectedTotalCents).toBe(String(totalCents))
					expect(named.metadata.usedEntitlementCouponIds || undefined).toBe(
						taken ? ENTITLEMENT_SITE_COUPON_ID : undefined,
					)
				},
			)

			it.each([
				['no credit', { status: 0 }],
				['a credit', { expires: null }],
				['an exclusive credit', { maxUses: -1, fields: { exclusive: true } }],
			])(
				'is refused when they paid the full $299 and hold %s',
				async (_, credit) => {
					state.entitlementCoupon = credit
					const paid = mine()
					let reads = 0
					Object.defineProperty(paid, 'totalAmount', {
						enumerable: true,
						get: () => {
							// Fail here, not hang, if the price is worked out over and over.
							if (++reads > 200) throw new Error('priced without end')
							return 299
						},
					})
					state.owned = [paid]
					const page = await post('/api/coursebuilder/prices-formatted', {
						productId: PRODUCT_ID,
						quantity: 1,
						autoApplyPPP: false,
					})
					expect(page.status).toBe(400)
					expect(await page.text()).toContain('pricing-total-not-positive')
					expect(await buy({ upgradeFromPurchaseId: 'mine' })).toBe('/error')
					expect(stripeFakes.createCheckoutSession).not.toHaveBeenCalled()
				},
			)

			const exclusive = { exclusive: true }
			const stackable = { stackable: true }
			// The credit, what they paid, a sale in cents or a share.
			it.each([
				['lower-without', exclusive, 149.5, 0],
				['lower-without', exclusive, 74.75, 0.25],
				['lower-without', exclusive, 149.5, 15_000],
				['same-without', exclusive, 100, 0],
				['lower-without', exclusive, 149.5, 12_000],
				['does-not-fit', stackable, 200, 0],
				['does-not-fit', stackable, 149.5, 5_000],
				[undefined, exclusive, 50, 0],
				[undefined, stackable, 149.5, 0],
			])(
				'the page says why a credit stays: %s (%o, paid %s, sale %s)',
				async (reason, fields, totalAmount, sale) => {
					vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
					state.saleCouponExpires = new Date(
						sale ? '2026-12-22T00:00:00.000Z' : '2026-12-20T00:00:00.000Z',
					)
					state.saleCents = sale > 1 ? sale : 0
					state.salePercent = sale > 1 ? 0 : sale
					state.entitlementCoupon = { maxUses: -1, fields }
					state.owned = [mine({ totalAmount })]
					const credit = reason && {
						amount: 100,
						discountType: 'fixed',
						onlyThisProduct: true,
						reason,
					}
					for (const link of [undefined, ENTITLEMENT_SITE_COUPON_ID])
						expect((await pagePrice(false, 1, link)).unusedCredit).toEqual(
							credit,
						)
					// A credit with no product can still be spent on something else.
					state.entitlementCoupon.restrictedToProductId = null
					expect((await pagePrice()).unusedCredit).toEqual(
						credit && { ...credit, onlyThisProduct: false },
					)
					delete state.entitlementCoupon.restrictedToProductId
					// Not next to team seats, and not for a credit they can't use.
					expect((await pagePrice(true)).unusedCredit).toBeUndefined()
					expect((await pagePrice(false, 3)).unusedCredit).toBeUndefined()
					for (const more of [
						{ status: 0 },
						{ restrictedToProductId: 'prod-other' },
						{ expires: new Date('2026-12-20T00:00:00.000Z') },
						{ paidCouponUsedUp: true },
						{ fields: {} },
					]) {
						state.entitlementCoupon = { maxUses: -1, fields, ...more }
						expect((await pagePrice()).unusedCredit).toBeUndefined()
					}
					state.entitlementCoupon = { maxUses: -1, fields }
					state.creditType = 'special'
					expect((await pagePrice()).unusedCredit).toBeUndefined()
					state.hasCredit = false
					expect((await pagePrice()).unusedCredit).toBeUndefined()
				},
			)

			it('names the bigger of two credits that stay', async () => {
				vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
				state.saleCouponExpires = new Date('2026-12-20T00:00:00.000Z')
				state.secondCredit = true
				state.secondCreditCents = 12_500
				state.entitlementCoupon = { maxUses: -1, fields: exclusive }
				state.owned = [mine()]
				expect((await pagePrice()).unusedCredit).toEqual({
					amount: 125,
					discountType: 'fixed',
					onlyThisProduct: true,
					reason: 'lower-without',
				})
			})

			it('names the share of a percentage credit that stays', async () => {
				vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
				state.saleCents = 0
				state.salePercent = 0.5
				state.creditCents = 0
				state.creditPercent = 0.2
				state.entitlementCoupon = { maxUses: -1, fields: exclusive }
				state.owned = [mine()]
				expect(await pagePrice()).toMatchObject({
					calculatedPrice: 74.75,
					unusedCredit: {
						amount: 0.2,
						discountType: 'percentage',
						reason: 'lower-without',
					},
				})
			})

			it.each([undefined, ENTITLEMENT_SITE_COUPON_ID, 'coupon-credit-2'])(
				'one of two equal exclusive credits is used (link: %s)',
				async (link) => {
					vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
					state.saleCouponExpires = new Date('2026-12-20T00:00:00.000Z')
					state.secondCredit = true
					state.entitlementCoupon = { maxUses: -1, fields: { exclusive: true } }
					state.owned = [mine({ totalAmount: 74.75 })]
					expect(await order(link)).toBe(199)
					expect(['coupon-credit-100', 'coupon-credit-2']).toContain(
						creditMarked(),
					)
				},
			)

			it.each([undefined, ENTITLEMENT_SITE_COUPON_ID])(
				'an exclusive credit is used on a regional place on a smaller course, in a sale (link: %s)',
				async (link) => {
					vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
					state.saleCents = 0
					state.salePercent = 0.25
					state.creditCents = 20_000
					state.entitlementCoupon = { maxUses: -1, fields: { exclusive: true } }
					state.owned = [mine({ productId: 'prod-small', totalAmount: 99 })]
					expect(await order(link)).toBe(99)
					expect(creditMarked()).toBe(ENTITLEMENT_SITE_COUPON_ID)
				},
			)

			it('an exclusive credit of exactly what they paid stays', async () => {
				vi.setSystemTime(new Date('2026-12-21T07:00:00.000Z'))
				state.saleCouponExpires = new Date('2026-12-20T00:00:00.000Z')
				// 299 - 32.09 is a hair under 266.91 in floating point.
				state.creditCents = 3_209
				state.entitlementCoupon = { maxUses: -1, fields: { exclusive: true } }
				state.owned = [mine({ totalAmount: 32.09 })]
				expect(await order()).toBe(266.91)
				const [{ metadata }] = stripeFakes.createCheckoutSession.mock.calls[0]
				expect(metadata.usedEntitlementCouponIds).toBeUndefined()

				// The same credit is used by somebody who paid a cent less.
				stripeFakes.createCheckoutSession.mockClear()
				state.owned = [mine({ totalAmount: 32.08 })]
				expect(await order()).toBe(266.91)
				const [used] = stripeFakes.createCheckoutSession.mock.calls[0]
				expect(used.metadata.usedEntitlementCouponIds).toBe(
					ENTITLEMENT_SITE_COUPON_ID,
				)
			})

			it('is what they paid once that upgrade is refunded', async () => {
				state.owned = [mine(), upgradeOfMine('Refunded')]
				expect(await order()).toBe(149.5)
				// The next order takes the link over, and may be refunded in turn.
				stripeFakes.createCheckoutSession.mockClear()
				state.owned = [
					mine(),
					own('Refunded', { id: 'first' }),
					upgradeOfMine('Refunded'),
				]
				expect(await order()).toBe(149.5)
			})

			it('leaves out what somebody else paid for the place before it', async () => {
				state.owned = [mine({ upgradedFromId: 'earlier' })]
				state.others = [
					own('Restricted', { id: 'earlier', totalAmount: 149.5, ...theirs }),
				]
				expect(await order()).toBe(149.5)
			})

			it('counts what they paid themselves for the place before it', async () => {
				state.owned = [
					mine({ upgradedFromId: 'earlier', totalAmount: 74.75 }),
					own('Restricted', { id: 'earlier', totalAmount: 74.75 }),
				]
				expect(await order()).toBe(149.5)
			})
		})

		// 149.50 is what they paid for their regional place.
		const team = (seats: number, more = {}) =>
			own('Valid', {
				id: 'team',
				totalAmount: 299 * seats,
				bulkCouponId: 'team',
				bulkCoupon: { id: 'team', status: 1, maxUses: seats, usedCount: 1 },
				...more,
			})
		const regionalPlace = () =>
			own('Restricted', { id: 'mine', totalAmount: 149.5 })
		const SALE_DAY = new Date('2026-12-21T07:00:00.000Z')

		it.each(
			[3, 12].flatMap((seats) =>
				[0, 5_000].flatMap((sale) =>
					['before', 'after'].flatMap((when) =>
						[false, true].map(
							(withCredit) => [seats, when, sale, withCredit] as const,
						),
					),
				),
			),
		)(
			'takes off what they paid for a regional place when they also have %i team seats, bought %s it (sale of %i cents, a credit that is off: %s)',
			async (seats, when, sale, withCredit) => {
				state.country = 'BH'
				state.saleCents = sale
				state.hasCredit = withCredit
				if (sale) vi.setSystemTime(SALE_DAY)
				const order = async () => {
					const quote = await pagePrice()
					const { metadata } = await buy({
						upgradeFromPurchaseId: quote.upgradeFromPurchaseId,
						couponId: quote.appliedMerchantCoupon?.id,
						usedCouponId: quote.usedCouponId,
					})
					expect(metadata.expectedTotalCents).toBe(
						String(Math.round(quote.calculatedPrice * 100)),
					)
					expect(metadata.upgradedFromPurchaseId).toBe('mine')
					expect(metadata.bulk).toBe('false')
					stripeFakes.createCheckoutSession.mockClear()
					// Only a regional coupon keeps the place regional.
					expect(quote.appliedMerchantCoupon?.type).not.toBe('ppp')
					return quote.calculatedPrice
				}
				state.owned = [regionalPlace()]
				const alone = await order()
				expect(alone).toBe(sale && withCredit ? 99.5 : 149.5)
				state.owned =
					when === 'before'
						? [team(seats), regionalPlace()]
						: [regionalPlace(), team(seats)]
				// Twelve seats bring 25% off, which beats the sale.
				expect(await order()).toBe(seats === 12 ? 112.12 : 149.5)
			},
		)

		it('sells their own place to somebody who has a team, at the price on the page', async () => {
			state.owned = [team(3)]
			const quote = await pagePrice()
			expect(quote.upgradeFromPurchaseId).toBeUndefined()
			const { metadata } = await buy()
			expect(metadata.expectedTotalCents).toBe(
				String(Math.round(quote.calculatedPrice * 100)),
			)
			expect(metadata.bulk).toBe('false')
		})

		it.each([
			['Restricted', 'US', undefined],
			['Restricted', 'IN', undefined],
			['Restricted', 'US', 'coupon-bypass'],
			['Valid', 'US', undefined],
		])(
			'sells an ordinary order when it names a %s purchase of something else (%s, link: %s)',
			async (status, country, link) => {
				state.country = country
				const plain = await pagePrice(false, 1, link)
				state.owned = [own(status, { id: 'mine', productId: 'prod-loose' })]
				const quote = await pagePrice(false, 1, link, 'mine')
				expect(quote.calculatedPrice).toBe(plain.calculatedPrice)
				expect(quote.upgradeFromPurchaseId).toBeUndefined()
				const { metadata, success_url } = await buy({
					...MINE,
					couponId: quote.appliedMerchantCoupon?.id,
					usedCouponId: quote.usedCouponId,
				})
				expect(metadata.expectedTotalCents).toBe(
					String(Math.round(plain.calculatedPrice * 100)),
				)
				expect(metadata.upgradeFromPurchaseId).toBeUndefined()
				expect(metadata.upgradedFromPurchaseId).toBeUndefined()
				expect(metadata.appliedPPPStripeCouponId).toBeUndefined()
				expect(success_url).toContain('/thanks/purchase')
			},
		)

		it.each([
			['names nothing', ['Restricted'], {}],
			[
				'names another purchase',
				['Restricted'],
				{ upgradeFromPurchaseId: 'other' },
			],
			['comes after full access', ['Restricted', 'Valid'], MINE],
			[
				'asks for the regional price',
				['Restricted'],
				{ ...MINE, couponId: 'mc-ppp-75' },
			],
		])(
			'cannot lift a regional limit when the order %s',
			async (_, statuses, more) => {
				state.country = 'IN'
				state.owned = statuses.map((status, i) =>
					own(status, { id: i ? `mine-${i}` : 'mine', totalAmount: 74.75 }),
				)
				// Asking for the price makes the regional coupon exist.
				await pagePrice()
				expect(await buy(more)).toBe(OWNED)
			},
		)
	})

	describe('enrollment window and seats', () => {
		const NOW = '2026-12-21T07:00:00.000Z'
		const BEFORE = '2026-12-01T00:00:00.000Z'
		const AFTER = '2027-01-10T00:00:00.000Z'
		const OPEN = { openEnrollment: BEFORE, closeEnrollment: AFTER }
		const CLOSED = { openEnrollment: BEFORE, closeEnrollment: BEFORE }
		const BYPASS = '&couponId=mc-bypass&usedCouponId=coupon-bypass'

		const buy = (query = '') =>
			postCheckoutThroughProductionWiring(
				new NextRequest(
					`https://www.aihero.dev/api/coursebuilder/checkout/stripe?productId=${PRODUCT_ID}&priceId=${PRICE_ID}&quantity=1&bulk=false&cancelUrl=https%3A%2F%2Fwww.aihero.dev%2F${query}`,
					{ method: 'POST' },
				),
			)
		const expectRefused = (response: Response, reason: string) => {
			expect(response.status).toBe(303)
			expect(response.headers.get('location')).toBe(
				`https://www.aihero.dev/subscribe/error?reason=${reason}`,
			)
			for (const call of Object.values(stripeFakes))
				expect(call).not.toHaveBeenCalled()
		}

		beforeEach(() => {
			vi.setSystemTime(new Date(NOW))
		})

		it.each([
			['closed', CLOSED, 'enrollment-closed'],
			[
				'at the close instant',
				{ ...OPEN, closeEnrollment: NOW },
				'enrollment-closed',
			],
			['not open yet', { openEnrollment: AFTER }, 'enrollment-not-open'],
			[
				'at the open instant',
				{ ...OPEN, openEnrollment: NOW },
				'enrollment-not-open',
			],
		])(
			'never reaches Stripe when enrollment is %s',
			async (_, fields, reason) => {
				for (const type of ['cohort', 'live', 'self-paced']) {
					state.product = { type }
					state.productFields = fields
					expectRefused(await buy(), reason)
					expectRefused(await buy('&allowPurchase=true'), reason)
					expectRefused(await buy('&quantity=5'), reason)
				}
			},
		)

		it.each([
			['sold out', 12, 1, 'sold-out'],
			['oversold', 15, 1, 'sold-out'],
			['asked for more seats than are left', 10, 3, 'not-enough-seats'],
		])('never reaches Stripe when %s', async (_, taken, quantity, reason) => {
			for (const type of ['cohort', 'live', 'self-paced']) {
				state.product = { type, quantityAvailable: 12 }
				state.seatsTaken.mockResolvedValue(taken)
				expectRefused(await buy(`&quantity=${quantity}`), reason)
				expectRefused(
					await buy(`&quantity=${quantity}&allowPurchase=true`),
					reason,
				)
			}
		})

		it.each([
			['an open cohort', 'cohort', -1, OPEN],
			['a cohort with one seat left', 'cohort', 1, OPEN],
			['a self-paced product with no dates', 'self-paced', -1, {}],
			[
				'a product with broken dates',
				'cohort',
				-1,
				{ openEnrollment: 'soon', closeEnrollment: 'x' },
			],
		])('sells %s', async (_, type, quantityAvailable, fields) => {
			state.product = { type, quantityAvailable }
			state.productFields = fields
			await buy()
			expect(stripeFakes.createCheckoutSession).toHaveBeenCalledOnce()
			if (quantityAvailable === -1)
				expect(state.seatsTaken).not.toHaveBeenCalled()
		})

		// Course Builder charges for the last quantity in the URL, so that is
		// the one to check.
		it('checks the same repeated quantity that Stripe is asked to charge', async () => {
			state.product = { quantityAvailable: 12 }
			state.seatsTaken.mockResolvedValue(9)
			expectRefused(await buy('&quantity=2&quantity=8'), 'not-enough-seats')

			await buy('&quantity=8&quantity=2')
			expect(stripeFakes.createCheckoutSession).toHaveBeenCalledOnce()
			expect(
				stripeFakes.createCheckoutSession.mock.calls[0]![0].line_items,
			).toEqual([expect.objectContaining({ quantity: 2 })])
		})

		it('sells and logs when the seat count cannot be read', async () => {
			state.product = { quantityAvailable: 12 }
			state.seatsTaken.mockRejectedValue(new Error('count unavailable'))
			state.logError.mockRejectedValueOnce(new Error('log unavailable'))
			await buy()
			expect(stripeFakes.createCheckoutSession).toHaveBeenCalledOnce()
			expect(state.logError).toHaveBeenCalledWith(
				'checkout.seat_count_failed',
				{ productId: PRODUCT_ID, error: 'count unavailable' },
			)
		})

		it('lets a valid bypass coupon buy after close and past the limit', async () => {
			state.productFields = CLOSED
			await buy(BYPASS)
			expect(stripeFakes.createCheckoutSession).toHaveBeenCalledTimes(1)

			state.productFields = OPEN
			state.product = { quantityAvailable: 12 }
			state.seatsTaken.mockResolvedValue(12)
			await buy(BYPASS)
			expect(stripeFakes.createCheckoutSession).toHaveBeenCalledTimes(2)
		})

		it.each([
			['expired', { expires: new Date(BEFORE) }, BYPASS],
			['used up', { usedCount: 1 }, BYPASS],
			['disabled', { status: 0 }, BYPASS],
			['for another product', { restrictedToProductId: 'prod-other' }, BYPASS],
			[
				'without the stored flag',
				{ fields: {} },
				`${BYPASS}&bypassSoldOut=true`,
			],
			[
				'exclusive to someone else',
				{ fields: { bypassSoldOut: true, exclusive: true } },
				BYPASS,
			],
			['made up', {}, '&usedCouponId=made-up'],
			[
				'made up beside a real discount',
				{},
				'&couponId=mc-bypass&usedCouponId=made-up',
			],
		])('refuses a coupon that is %s', async (_, coupon, query) => {
			state.productFields = CLOSED
			state.bypassCoupon = coupon
			expectRefused(await buy(query), 'enrollment-closed')
		})
	})
})
