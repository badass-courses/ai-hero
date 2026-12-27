import type Stripe from 'stripe'
import { describe, expect, it, vi } from 'vitest'

import { resolveServerComputedCheckoutCoupon } from '@/coursebuilder/server-computed-checkout-coupon'
import { createCheckoutLoginHandoff } from '@/lib/checkout-login-handoff'
import type { CheckoutLoginHandoffStore } from '@/lib/checkout-login-handoff-store'
import { resolveLoggedInCheckoutPricing } from '@/lib/logged-in-checkout-pricing'
import { paidCouponPricingView } from '@/lib/paid-coupon-pricing-view'
import { appTeamPriceSource } from '@/lib/team-invoice/app-team-price-source'

import { formatPricesForProduct } from '@coursebuilder/commerce/format-prices-for-product'
import type { CommerceAdapter } from '@coursebuilder/commerce'
import { stripeCheckout } from '@coursebuilder/commerce/stripe-checkout'
import { StripePaymentAdapter } from '@coursebuilder/commerce/stripe-provider'
import type {
	PaymentsAdapter,
	PaymentsProviderConsumerConfig,
} from '@coursebuilder/core/types'

const PRODUCT_ID = 'product-ma254'
const USER_ID = 'user_contract'
const DEFAULT_SITE_COUPON_ID = 'coupon_intro_100'
const DEFAULT_MERCHANT_COUPON_ID = 'merchant_intro_100'
const CREDIT_SITE_COUPON_ID = 'coupon_alumni_credit_200'

const product = {
	id: PRODUCT_ID,
	name: 'AI Coding Crash Course',
	status: 1,
	type: 'self-paced',
	createdAt: new Date('2026-08-01T00:00:00.000Z'),
}

const price = {
	id: 'price_ai_coding_crash_course',
	productId: PRODUCT_ID,
	unitAmount: 299,
	status: 1,
	createdAt: new Date('2026-08-01T00:00:00.000Z'),
}

const defaultMerchantCoupon = {
	id: DEFAULT_MERCHANT_COUPON_ID,
	identifier: 'stripe_intro_100',
	amountDiscount: 10000,
	type: 'special',
	status: 1,
	merchantAccountId: 'merchant_ai_hero',
}

const defaultSiteCoupon = {
	id: DEFAULT_SITE_COUPON_ID,
	code: 'INTRO100',
	merchantCouponId: DEFAULT_MERCHANT_COUPON_ID,
	status: 0,
	fields: { stackable: true },
	maxUses: -1,
	default: true,
	usedCount: 0,
	createdAt: new Date('2026-08-01T00:00:00.000Z'),
	percentageDiscount: 0,
	amountDiscount: 10000,
	expires: null,
	bulkPurchases: [],
	redeemedBulkCouponPurchases: [],
	restrictedToProductId: PRODUCT_ID,
	bulkPurchaseId: null,
	organizationId: null,
}

const pppTiers = [
	{ country: 'CZ', percentage: 0.4, total: 179.4 },
	{ country: 'BZ', percentage: 0.45, total: 164.45 },
	{ country: 'BH', percentage: 0.5, total: 149.5 },
	{ country: 'AM', percentage: 0.55, total: 134.55 },
	{ country: 'AL', percentage: 0.6, total: 119.6 },
	{ country: 'BJ', percentage: 0.65, total: 104.65 },
	{ country: 'TH', percentage: 0.65, total: 104.65 },
	{ country: 'AR', percentage: 0.7, total: 89.7 },
	{ country: 'TR', percentage: 0.7, total: 89.7 },
	{ country: 'AF', percentage: 0.75, total: 74.75 },
] as const

const pppCoupons: ReadonlyMap<
	number,
	{
		id: string
		identifier: string
		percentageDiscount: number
		type: 'ppp'
		status: number
		merchantAccountId: string
	}
> = new Map(
	pppTiers.map(({ percentage }) => [
		percentage,
		{
			id: `merchant_ppp_${percentage * 100}`,
			identifier: `stripe_ppp_${percentage * 100}`,
			percentageDiscount: percentage,
			type: 'ppp',
			status: 1,
			merchantAccountId: 'merchant_ai_hero',
		},
	]),
)

type Credit =
	| { kind: 'none' }
	| { kind: 'irrelevant'; amount: 3700 | 4500 }
	| { kind: 'exclusive'; amount: 19000 | 19435 | 20000 }
	| { kind: 'ordinary'; amount: 2000 | 20000 }

function creditRecords(credit: Credit) {
	if (credit.kind === 'none') return null

	const exclusive = credit.kind === 'exclusive'
	const siteCoupon = {
		...defaultSiteCoupon,
		id: exclusive ? CREDIT_SITE_COUPON_ID : `coupon_${credit.kind}_${credit.amount}`,
		code: 'CREDIT',
		status: 1,
		merchantCouponId: exclusive
			? 'merchant_alumni_credit_200'
			: `merchant_${credit.kind}_${credit.amount}`,
		fields: exclusive ? { exclusive: true } : { stackable: true },
		default: false,
		amountDiscount: credit.amount,
		restrictedToProductId:
			credit.kind === 'irrelevant' ? 'other_product' : PRODUCT_ID,
	}
	const merchantCoupon = {
		id: siteCoupon.merchantCouponId,
		identifier: `stripe_${credit.kind}_${credit.amount}`,
		amountDiscount: credit.amount,
		type: exclusive ? 'special credit' : 'special',
		status: 1,
		merchantAccountId: 'merchant_ai_hero',
	}

	return { siteCoupon, merchantCoupon }
}

function createAppAdapter({
	credit = { kind: 'none' },
	purchaseStatus = 'Restricted',
}: {
	credit?: Credit
	purchaseStatus?: 'Restricted' | 'Valid'
} = {}): CommerceAdapter {
	const records = creditRecords(credit)

	return {
		getProduct: vi.fn(async () => product as never),
		getPriceForProduct: vi.fn(async () => price as never),
		getPurchase: vi.fn(async () => null),
		getPurchasesForUser: vi.fn(async (userId?: string) =>
			userId
				? ([
						{
							id: 'purchase_prior',
							userId,
							productId: 'product_prior',
							merchantChargeId: 'charge_prior',
							merchantAccountId: 'merchant_ai_hero',
							status: purchaseStatus,
							totalAmount: 40,
							createdAt: new Date('2026-01-01T00:00:00.000Z'),
							fields: {},
						},
					] as never)
				: [],
		),
		getUser: vi.fn(
			async (id: string) =>
				({
					id,
					email: 'learner@example.test',
				}) as never,
		),
		getMerchantCustomerForUserId: vi.fn(async () => ({
			id: 'merchant_customer_contract',
			identifier: 'cus_contract',
		} as never)),
		getMerchantProductForProductId: vi.fn(async () => ({
			id: 'merchant_product_contract',
			identifier: 'prod_stripe_contract',
			productId: PRODUCT_ID,
			merchantAccountId: 'merchant_ai_hero',
			status: 1,
			createdAt: new Date('2026-08-01T00:00:00.000Z'),
		} as never)),
		getMerchantPriceForProductId: vi.fn(async () => ({
			id: 'merchant_price_contract',
			identifier: 'price_stripe_contract',
			merchantProductId: 'merchant_product_contract',
			status: 1,
			priceId: price.id,
			createdAt: new Date('2026-08-01T00:00:00.000Z'),
		} as never)),
		getDefaultCoupon: vi.fn(async () => ({
			defaultMerchantCoupon: defaultMerchantCoupon as never,
			defaultCoupon: defaultSiteCoupon as never,
		})),
		getEntitlementTypeByName: vi.fn(async () => ({
			id: 'entitlement_type_credit',
			name: 'apply_special_credit',
		})),
		getEntitlementsForUser: vi.fn(async () =>
			records
				? ([
						{
							id: 'entitlement_credit',
							userId: USER_ID,
							sourceType: 'COUPON',
							sourceId: records.siteCoupon.id,
							entitlementType: 'entitlement_type_credit',
							metadata: {},
						},
					] as never)
				: [],
		),
		getCoupon: vi.fn(async (id: string) => {
			if (id === DEFAULT_SITE_COUPON_ID) return defaultSiteCoupon as never
			if (records && id === records.siteCoupon.id) {
				return records.siteCoupon as never
			}
			return null
		}),
		getMerchantCoupon: vi.fn(async (id: string) => {
			if (id === DEFAULT_MERCHANT_COUPON_ID) {
				return defaultMerchantCoupon as never
			}
			if (records && id === records.merchantCoupon.id) {
				return records.merchantCoupon as never
			}
			return (
				(Array.from(pppCoupons.values()).find((coupon) => coupon.id === id) as never) ||
				null
			)
		}),
		getMerchantCouponsForTypeAndPercent: vi.fn(
			async ({ type, percentageDiscount }) =>
				type === 'ppp' && pppCoupons.has(percentageDiscount)
					? ([pppCoupons.get(percentageDiscount)] as never)
					: [],
		),
		getMerchantCouponForTypeAndAmount: vi.fn(async () => null),
		createMerchantCoupon: vi.fn(async () => ({ id: 'merchant_stacked' }) as never),
	} as unknown as CommerceAdapter
}

function providerSession(params: Stripe.Checkout.SessionCreateParams) {
	const subtotal = Number(params.metadata?.subtotalCents)
	const total = Number(params.metadata?.expectedTotalCents)
	return {
		id: 'cs_contract',
		url: 'https://checkout.stripe.test/cs_contract',
		amount_subtotal: subtotal,
		amount_total: total,
		total_details: {
			amount_discount: subtotal - total,
			amount_shipping: 0,
			amount_tax: 0,
		},
		metadata: params.metadata,
		mode: 'payment',
		status: 'open',
	} as Stripe.Checkout.Session
}

function createPaymentsAdapter() {
	const createPromotionCode = vi.fn(
		async (_params: Stripe.PromotionCodeCreateParams) => 'promo_contract',
	)
	const createCoupon = vi.fn(
		async (_params: Stripe.CouponCreateParams) => 'stripe_stacked_contract',
	)
	const createCheckoutSession = vi.fn(
		async (params: Stripe.Checkout.SessionCreateParams) => providerSession(params),
	)
	const expireCheckoutSession = vi.fn(
		async (id: string) => ({ id, status: 'expired' }) as Stripe.Checkout.Session,
	)

	const adapter: PaymentsAdapter = {
		getCouponPercentOff: vi.fn(async (identifier: string) => {
			return (
				Array.from(pppCoupons.values()).find(
					(coupon) => coupon.identifier === identifier,
				)?.percentageDiscount ?? 0
			)
		}),
		getCouponAmountOff: vi.fn(async () => 0),
		createCoupon,
		createPromotionCode,
		createCheckoutSession,
		expireCheckoutSession,
		getCheckoutSession: vi.fn(async () => providerSession({
			metadata: { subtotalCents: '29900', expectedTotalCents: '29900' },
		} as Stripe.Checkout.SessionCreateParams)),
		createCustomer: vi.fn(async () => 'cus_contract'),
		verifyWebhookSignature: vi.fn(async () => true),
		getCustomer: vi.fn(async () => ({ id: 'cus_contract' }) as never),
		updateCustomer: vi.fn(async () => undefined),
		refundCharge: vi.fn(async () => ({}) as never),
		getProduct: vi.fn(async () => ({}) as never),
		getPrice: vi.fn(async (id: string) => ({
			id,
			unit_amount: 29900,
			currency: 'usd',
			recurring: null,
		}) as never),
		updateProduct: vi.fn(async () => undefined),
		updatePrice: vi.fn(async () => undefined),
		createPrice: vi.fn(async () => ({}) as never),
		createProduct: vi.fn(async () => ({}) as never),
		getSubscription: vi.fn(async () => ({}) as never),
		getInvoice: vi.fn(async () => ({}) as never),
		getBillingPortalUrl: vi.fn(async () => 'https://example.test/billing'),
		updateSubscriptionItemQuantity: vi.fn(async () => ({}) as never),
	}

	return {
		adapter,
		createPromotionCode,
		createCoupon,
		createCheckoutSession,
		expireCheckoutSession,
	}
}

function checkoutConfig(
	paymentsAdapter: PaymentsAdapter,
): PaymentsProviderConsumerConfig {
	return {
		baseSuccessUrl: 'https://www.aihero.dev',
		cancelUrl: 'https://www.aihero.dev/cancel',
		errorRedirectUrl: 'https://www.aihero.dev/checkout-error',
		paymentsAdapter,
	}
}

async function checkout({
	country,
	credit = { kind: 'none' },
	purchaseStatus = 'Restricted',
	user = true,
	couponId,
	appAdapter,
	quantity = 1,
	autoApplyPPP = true,
	bulk = quantity > 1,
}: {
	country: string
	credit?: Credit
	purchaseStatus?: 'Restricted' | 'Valid'
	user?: boolean
	couponId?: string
	appAdapter?: CommerceAdapter
	quantity?: number
	autoApplyPPP?: boolean
	bulk?: boolean
}) {
	const payments = createPaymentsAdapter()
	const result = await stripeCheckout({
		params: {
			productId: PRODUCT_ID,
			...(user && { userId: USER_ID }),
			country,
			quantity,
			bulk,
			cancelUrl: 'https://www.aihero.dev/cancel',
			...(couponId && { couponId }),
		},
		config: { ...checkoutConfig(payments.adapter), autoApplyPPP },
		adapter: appAdapter ?? createAppAdapter({ credit, purchaseStatus }),
	})
	const payload = payments.createCheckoutSession.mock.calls[0]?.[0]

	return { payments, payload, result }
}

const yearEndTiers = [0.15, 0.25, 0.35].map((percentageDiscount) => ({
	...defaultMerchantCoupon,
	id: `merchant_bulk_${percentageDiscount}`,
	identifier: `stripe_bulk_${percentageDiscount}`,
	type: 'bulk',
	amountDiscount: 0,
	percentageDiscount,
}))

const saleExpires = new Date('2026-12-18T08:00:00Z')
const duringSale = new Date(saleExpires.getTime() - 1)
const afterSale = new Date(saleExpires.getTime() + 1)

function yearEndAdapter(
	at: Date,
	amountDiscount = 15000,
	buyer: Parameters<typeof createAppAdapter>[0] = {
		credit: { kind: 'exclusive', amount: 20000 },
	},
): CommerceAdapter {
	const adapter = createAppAdapter(buyer)
	const merchant = { ...defaultMerchantCoupon, type: 'fixed', amountDiscount }
	const site = {
		...defaultSiteCoupon,
		status: 1,
		amountDiscount,
		expires: saleExpires,
	}
	return {
		...adapter,
		getDefaultCoupon: async ([productId] = []) =>
			productId === PRODUCT_ID && at < saleExpires
				? { defaultCoupon: site, defaultMerchantCoupon: merchant }
				: null,
		getCoupon: async (id) =>
			id === site.id ? site : adapter.getCoupon(id),
		getMerchantCoupon: async (id) =>
			id === merchant.id
				? merchant
				: (yearEndTiers.find((tier) => tier.id === id) ??
					adapter.getMerchantCoupon(id)),
		getMerchantCouponsForTypeAndPercent: async (query) =>
			query.type === 'bulk'
				? yearEndTiers.filter(
						(tier) => tier.percentageDiscount === query.percentageDiscount,
					)
				: adapter.getMerchantCouponsForTypeAndPercent(query),
	}
}

async function yearEndQuote(
	adapter: CommerceAdapter,
	quantity: number,
	userId?: string,
) {
	const sale = await adapter.getDefaultCoupon([PRODUCT_ID])
	return formatPricesForProduct({
		productId: PRODUCT_ID,
		quantity,
		userId,
		merchantCouponId: sale?.defaultMerchantCoupon.id,
		usedCouponId: sale?.defaultCoupon.id,
		ctx: adapter,
	})
}

describe('Year-end single-seat pricing contract', () => {
	it.each([
		{ country: 'VN', percentage: 0.65, total: 104.65 },
		{ country: 'PH', percentage: 0.65, total: 104.65 },
		{ country: 'IN', percentage: 0.75, total: 74.75 },
		{ country: 'BH', percentage: 0.5, total: 149 },
	])('quotes and checks out the lower eligible price in $country', async ({ country, percentage, total }) => {
		const ctx = yearEndAdapter(duringSale, 15000, {})
		const selectedPPP = pppCoupons.get(percentage)!
		for (const [couponId, autoApplyPPP] of [
			[undefined, true],
			[undefined, false],
			[selectedPPP.id, false],
			[selectedPPP.id, true],
		] as const) {
			const pppWins = total < 149 && (autoApplyPPP || Boolean(couponId))
			const expected = pppWins ? total : 149
			const quote = await formatPricesForProduct({
				ctx, productId: PRODUCT_ID, quantity: 1, userId: USER_ID, country, autoApplyPPP,
				merchantCouponId: couponId ?? DEFAULT_MERCHANT_COUPON_ID,
				usedCouponId: couponId ?? DEFAULT_SITE_COUPON_ID,
			})
			const { payments, payload } = await checkout({ country, appAdapter: ctx, couponId, autoApplyPPP })
			expect.soft(quote).toMatchObject({ calculatedPrice: expected, appliedDiscountType: pppWins ? 'ppp' : 'fixed' })
			expect.soft(quote.availableCoupons.map((coupon) => coupon?.id)).toEqual(total < 149 ? [selectedPPP.id] : [])
			expect.soft(payload?.metadata).toMatchObject({
				expectedTotalCents: String(Math.round(expected * 100)),
				pricingCandidate: pppWins ? 'ppp' : 'sale',
				provenanceIds: pppWins ? selectedPPP.id : DEFAULT_MERCHANT_COUPON_ID,
			})
			expect.soft(payload?.discounts).toHaveLength(1)
			expect.soft(payments.createPromotionCode).toHaveBeenCalledWith(
				expect.objectContaining({ coupon: pppWins ? selectedPPP.identifier : defaultMerchantCoupon.identifier }),
			)
		}
	})

	it.each([
		{ country: 'VN', total: 99, candidate: 'credit', discount: 'fixed' },
		{ country: 'IN', total: 74.75, candidate: 'ppp', discount: 'ppp' },
	])('chooses one discount for eligible alumni in $country', async ({ country, total, candidate, discount }) => {
		const ctx = yearEndAdapter(duringSale)
		const quote = await formatPricesForProduct({
			ctx, productId: PRODUCT_ID, quantity: 1, userId: USER_ID, country,
			merchantCouponId: DEFAULT_MERCHANT_COUPON_ID, usedCouponId: DEFAULT_SITE_COUPON_ID,
		})
		const { payments, payload } = await checkout({ country, appAdapter: ctx })
		expect.soft(quote).toMatchObject({ calculatedPrice: total, appliedDiscountType: discount })
		expect.soft(quote.stackableDiscounts).toBeUndefined()
		expect.soft(payload?.metadata).toMatchObject({ expectedTotalCents: String(Math.round(total * 100)), pricingCandidate: candidate })
		expect.soft(payload?.discounts).toHaveLength(1)
		expect.soft(payments.createCoupon).not.toHaveBeenCalled()
	})

	it.each([
		{ country: 'VN', percentage: 0.65 },
		{ country: 'IN', percentage: 0.75 },
	])('recomputes the selected $country regional coupon at the app checkout boundary', async ({ country, percentage }) => {
		const adapter = yearEndAdapter(duringSale, 15000, {})
		await expect(resolveServerComputedCheckoutCoupon({
			adapter, productId: PRODUCT_ID, quantity: 1, verifiedUserId: USER_ID, country,
		})).resolves.toEqual({ id: pppCoupons.get(percentage)!.id, type: 'ppp' })
	})

	it('does not start a PPP-restricted checkout after login without opting in', async () => {
		const appAdapter = yearEndAdapter(duringSale, 15000, {})
		const pricing = await resolveLoggedInCheckoutPricing({
			adapter: appAdapter,
			handoffStore: {
				issue: vi.fn(), claim: vi.fn(), complete: vi.fn(),
				failRetryable: vi.fn(), failTerminal: vi.fn(),
			},
			verifiedUserId: USER_ID,
			checkoutParams: { productId: PRODUCT_ID, quantity: 1 },
			trustedCountry: 'VN',
		})
		if (pricing.kind !== 'ready') throw new Error('expected ready pricing')
		const { payload } = await checkout({ country: pricing.country, appAdapter, couponId: pricing.couponId })
		expect(payload?.metadata).toMatchObject({ expectedTotalCents: '14900', pricingCandidate: 'sale' })
	})

	it.each([
		{ amount: 2000, total: 149, candidate: 'sale' },
		{ amount: 20000, total: 99, candidate: 'credit' },
	] as const)('treats a $amount-cent stackable credit as a standalone choice during sale', async ({ amount, total, candidate }) => {
		const appAdapter = yearEndAdapter(duringSale, 15000, { credit: { kind: 'ordinary', amount } })
		const { payments, payload } = await checkout({ country: 'BH', appAdapter })
		expect(payload?.metadata).toMatchObject({ expectedTotalCents: String(total * 100), pricingCandidate: candidate })
		expect(payments.createCoupon).not.toHaveBeenCalled()
	})

	it('still gives a buyer with an unrelated Valid purchase the sale, not automatic PPP', async () => {
		const ctx = yearEndAdapter(duringSale, 15000, { purchaseStatus: 'Valid' })
		const quote = await formatPricesForProduct({
			ctx, productId: PRODUCT_ID, quantity: 1, userId: USER_ID, country: 'IN',
			merchantCouponId: DEFAULT_MERCHANT_COUPON_ID, usedCouponId: DEFAULT_SITE_COUPON_ID,
		})
		expect(quote).toMatchObject({ calculatedPrice: 149, availableCoupons: [] })
		for (const couponId of [undefined, pppCoupons.get(0.75)!.id]) {
			const { payload } = await checkout({ country: 'IN', appAdapter: ctx, couponId })
			expect(payload?.metadata).toMatchObject({ expectedTotalCents: '14900', pricingCandidate: 'sale' })
		}
	})
})

describe('Year-end team pricing contract', () => {
	it.each([
		[1, 299],
		[4, 1196],
		[5, 1270.75],
		[10, 2242.5],
		[30, 5830.5],
		[100, 19435],
	])(
		'quotes and charges the right price for %i seats before and after expiry',
		async (quantity, expiredTotal) => {
			for (const [at, expected, type, candidate] of [
				[duringSale, 149 * quantity, 'fixed', 'sale'],
				[afterSale, expiredTotal, quantity < 5 ? 'none' : 'bulk', quantity < 5 ? 'base' : 'bulk'],
			] as const) {
				const appAdapter = yearEndAdapter(at)
				const quote = await yearEndQuote(appAdapter, quantity)
				expect(quote).toMatchObject({
					calculatedPrice: expected,
					appliedDiscountType: type,
					bulk: quantity > 1,
				})
				const { payments, payload } = await checkout({
					country: 'US',
					quantity,
					appAdapter,
					user: false,
				})
				expect(payload?.metadata).toMatchObject({
					expectedTotalCents: String(Math.round(expected * 100)),
					pricingCandidate: candidate,
				})
				if (type === 'fixed' && quantity > 1) {
					expect(payments.createCoupon).toHaveBeenCalledTimes(1)
					expect(payments.createCoupon).toHaveBeenCalledWith(
						expect.objectContaining({ amount_off: 15000 * quantity }),
					)
					expect(payload?.discounts).toEqual([{ coupon: 'stripe_stacked_contract' }])
				}
			}
		},
	)

	it.each(['US', 'IN'])("charges one team seat the sale price, not the buyer's credit or region (%s)", async (country) => {
		const { payload } = await checkout({
			country,
			bulk: true,
			appAdapter: yearEndAdapter(duringSale),
		})
		expect(payload?.metadata).toMatchObject({
			bulk: 'true',
			expectedTotalCents: '14900',
			pricingCandidate: 'sale',
		})
		expect(payload?.metadata?.usedEntitlementCouponIds).toBeFalsy()
	})

	it('keeps the better bulk tier even for a signed-in buyer with a credit', async () => {
		const appAdapter = yearEndAdapter(duringSale, 3000)
		const quote = await yearEndQuote(appAdapter, 5, USER_ID)
		expect(quote).toMatchObject({ calculatedPrice: 1270.75, appliedDiscountType: 'bulk' })
		const { payload } = await checkout({ country: 'US', quantity: 5, appAdapter })
		expect(payload?.metadata).toMatchObject({
			expectedTotalCents: '127075',
			pricingCandidate: 'bulk',
		})
	})

	it('keeps the invoice, signed-in quote and checkout at $745 without stacking a credit', async () => {
		const appAdapter = yearEndAdapter(duringSale)
		const quote = await yearEndQuote(appAdapter, 5, USER_ID)
		expect(quote).toMatchObject({
			calculatedPrice: 745,
			appliedDiscountType: 'fixed',
			appliedCreditCouponIds: [],
		})
		const invoice = await appTeamPriceSource(appAdapter).price({
			productId: PRODUCT_ID,
			quantity: 5,
			existingSeats: 0,
			listUnitAmount: 29900,
			at: duringSale,
		})
		expect(invoice).toMatchObject({ kind: 'priced', amount: 74500, policy: 'app-sale:fixed' })
		const { payload } = await checkout({ country: 'US', quantity: 5, appAdapter })
		expect(payload?.metadata).toMatchObject({ expectedTotalCents: '74500', pricingCandidate: 'sale' })
	})

	it('recognizes a selected default merchant ID without changing other site links', async () => {
		const adapter = yearEndAdapter(duringSale)
		const options = {
			productId: PRODUCT_ID,
			quantity: 5,
			merchantCouponId: DEFAULT_MERCHANT_COUPON_ID,
			ctx: adapter,
		}
		await expect(formatPricesForProduct(options)).resolves.toMatchObject({
			calculatedPrice: 745,
			appliedDiscountType: 'fixed',
		})
		const otherCouponId = 'coupon_non_default_same_merchant'
		const activeSale = await adapter.getDefaultCoupon([PRODUCT_ID])
		if (!activeSale) throw new Error('Missing sale fixture')
		await expect(formatPricesForProduct({
			...options,
			usedCouponId: otherCouponId,
			ctx: {
				...adapter,
				getCoupon: async (id) => id === otherCouponId
					? { ...activeSale.defaultCoupon, id, default: false }
					: adapter.getCoupon(id),
			},
		})).resolves.toMatchObject({ calculatedPrice: 1270.75, appliedDiscountType: 'bulk' })
	})

	it('keeps opt-in PPP at $104.65 for an individual order', async () => {
		const { payload } = await checkout({
			country: 'TH',
			user: false,
			couponId: pppCoupons.get(0.65)?.id,
			appAdapter: yearEndAdapter(duringSale),
		})
		expect(payload?.metadata).toMatchObject({ expectedTotalCents: '10465', pricingCandidate: 'ppp' })
	})

	it('keeps the $99 alumni credit for an individual order', async () => {
		const { payload } = await checkout({
			country: 'US',
			appAdapter: yearEndAdapter(duringSale),
		})
		expect(payload?.metadata).toMatchObject({ expectedTotalCents: '9900', pricingCandidate: 'credit' })
	})
})

describe('AI Hero single-seat pricing contract', () => {
	it('keeps the public intro checkout at $199', async () => {
		const { payments, payload, result } = await checkout({
			country: 'US',
			user: false,
		})

		expect(payload?.metadata).toMatchObject({
			expectedTotalCents: '19900',
			pricingCandidate: 'sale',
			provenanceIds: DEFAULT_MERCHANT_COUPON_ID,
		})
		expect(payments.createPromotionCode).toHaveBeenCalledWith(
			expect.objectContaining({ coupon: defaultMerchantCoupon.identifier }),
		)
		expect(result).toEqual({
			redirect: 'https://checkout.stripe.test/cs_contract',
			status: 303,
		})
	})

	it.each(pppTiers)(
		'selects $percentage PPP in $country and carries matching provider provenance',
		async ({ country, percentage, total }) => {
			const { payments, payload } = await checkout({ country })
			const pppCoupon = pppCoupons.get(percentage)!

			expect(payload?.metadata).toMatchObject({
				expectedTotalCents: String(Math.round(total * 100)),
				pricingCandidate: 'ppp',
				provenanceIds: pppCoupon.id,
			})
			expect(payments.createPromotionCode).toHaveBeenCalledWith(
				expect.objectContaining({ coupon: pppCoupon.identifier }),
			)
			expect(payload?.discounts).toEqual([
				{ promotion_code: 'promo_contract' },
			])
		},
	)

	it.each([
		{ country: 'AR', amount: 3700 as const, total: 89.7 },
		{ country: 'AF', amount: 4500 as const, total: 74.75 },
	])(
		'ignores an irrelevant $amount-cent credit and keeps $country PPP at $total',
		async ({ country, amount, total }) => {
			const { payload } = await checkout({
				country,
				credit: { kind: 'irrelevant', amount },
			})

			expect(payload?.metadata).toMatchObject({
				expectedTotalCents: String(Math.round(total * 100)),
				pricingCandidate: 'ppp',
			})
			expect(payload?.metadata?.usedEntitlementCouponIds).toBeUndefined()
		},
	)

	it('uses the exclusive alumni credit when PPP is above $99', async () => {
		const { payload } = await checkout({
			country: 'AL',
			credit: { kind: 'exclusive', amount: 20000 },
		})

		expect(payload?.metadata).toMatchObject({
			expectedTotalCents: '9900',
			pricingCandidate: 'credit',
			usedEntitlementCouponIds: CREDIT_SITE_COUPON_ID,
		})
		expect(payload?.metadata?.provenanceIds).toContain(CREDIT_SITE_COUPON_ID)
	})

	it.each([
		{
			comparison: 'below',
			country: 'TR',
			alumniCredit: 20000 as const,
			loggedOutTotalCents: '8970',
			loggedInTotalCents: '8970',
			loggedInCandidate: 'ppp',
		},
		{
			comparison: 'equal to',
			country: 'TH',
			// Current $299 pricing has no PPP tier exactly equal to $99. This
			// synthetic entitlement makes the equality boundary explicit.
			alumniCredit: 19435 as const,
			loggedOutTotalCents: '10465',
			loggedInTotalCents: '10465',
			loggedInCandidate: 'credit',
		},
		{
			comparison: 'above',
			country: 'TH',
			alumniCredit: 20000 as const,
			loggedOutTotalCents: '10465',
			loggedInTotalCents: '9900',
			loggedInCandidate: 'credit',
		},
	] as const)(
		'keeps the lower valid price when $country PPP is $comparison alumni pricing, logged out and logged in',
		async ({
			country,
			alumniCredit,
			loggedOutTotalCents,
			loggedInTotalCents,
			loggedInCandidate,
		}) => {
			const loggedOut = await checkout({ country, user: false })
			const loggedIn = await checkout({
				country,
				credit: { kind: 'exclusive', amount: alumniCredit },
			})

			expect(loggedOut.payload?.metadata).toMatchObject({
				expectedTotalCents: loggedOutTotalCents,
				pricingCandidate: 'ppp',
			})
			expect(loggedIn.payload?.metadata).toMatchObject({
				expectedTotalCents: loggedInTotalCents,
				pricingCandidate: loggedInCandidate,
			})
		}
	)

	it.each([
		{ country: 'TR', alumniCredit: 20000 as const, totalCents: '8970' },
		{ country: 'TH', alumniCredit: 19000 as const, totalCents: '10465' },
	])(
		'uses lower $country PPP instead of the higher alumni price',
		async ({ country, alumniCredit, totalCents }) => {
			const { payload } = await checkout({
				country,
				credit: { kind: 'exclusive', amount: alumniCredit },
			})

			expect(payload?.metadata).toMatchObject({
				expectedTotalCents: totalCents,
				pricingCandidate: 'ppp',
			})
			expect(payload?.metadata?.usedEntitlementCouponIds).toBeUndefined()
		},
	)

	it('joins a signed Turkey login handoff to real coupon resolution and restricted checkout metadata', async () => {
		const now = new Date('2026-08-19T20:00:00.000Z')
		const secret = 'test-checkout-handoff-secret'
		const pppCoupon = pppCoupons.get(0.7)!
		const held = createAppAdapter({
			credit: { kind: 'exclusive', amount: 20000 },
		})
		const sale = { ...defaultSiteCoupon, status: 1 } as never
		const appAdapter: CommerceAdapter = {
			...held,
			getDefaultCoupon: async () => ({
				defaultMerchantCoupon: defaultMerchantCoupon as never,
				defaultCoupon: sale,
			}),
			getCoupon: async (id) =>
				id === DEFAULT_SITE_COUPON_ID ? sale : held.getCoupon(id),
		}
		const handoffStore: CheckoutLoginHandoffStore = {
			issue: async () => undefined,
			claim: async ({ nonceHash, userId }) => ({
				kind: 'acquired',
				claim: { nonceHash, claimId: 'claim-contract', userId },
			}),
			complete: async () => true,
			failRetryable: async () => true,
			failTerminal: async () => true,
		}
		const checkoutHandoffToken = createCheckoutLoginHandoff({
			secret,
			country: 'TR',
			pppSelected: true,
			productId: PRODUCT_ID,
			quantity: 1,
			nonce: 'nonce-pricing-contract',
			now,
		})

		const pricing = await resolveLoggedInCheckoutPricing({
			adapter: appAdapter,
			handoffStore,
			verifiedUserId: USER_ID,
			checkoutParams: {
				productId: PRODUCT_ID,
				quantity: 1,
				country: 'TR',
				couponId: pppCoupon.id,
			},
			checkoutHandoffToken,
			browserSession: 'browser-contract',
			trustedCountry: 'US',
			handoffSecret: secret,
			now: new Date('2026-08-19T20:05:00.000Z'),
		})

		expect(pricing.kind).toBe('ready')
		if (pricing.kind !== 'ready') throw new Error('expected ready pricing')
		expect(pricing.checkoutHandoff).toMatchObject({ valid: true })
		expect(pricing.couponAuthorization).toMatchObject({
			authorized: false,
			requestedPPP: true,
		})
		expect(pricing).toMatchObject({
			country: 'TR',
			couponId: pppCoupon.id,
			usedCouponId: undefined,
		})

		const { payload } = await checkout({
			country: pricing.country,
			credit: { kind: 'exclusive', amount: 20000 },
			couponId: pricing.couponId,
			appAdapter,
		})
		expect(payload?.metadata).toMatchObject({
			country: 'TR',
			expectedTotalCents: '8970',
			pricingCandidate: 'ppp',
			provenanceIds: pppCoupon.id,
		})
		expect(payload?.metadata?.appliedPPPStripeCouponId).toBeTruthy()
		expect(payload?.metadata?.usedEntitlementCouponIds).toBeUndefined()
	})

	describe.each([PRODUCT_ID, 'product-another-course'])(
		'signing in at checkout for %s',
		(productId) => {
			const now = new Date('2026-08-19T20:00:00.000Z')
			const secret = 'test-checkout-handoff-secret'
			async function signIn({
				ticked,
				getPurchase = async () => null,
				upgradeFromPurchaseId,
				upgradesFrom,
			}: {
				ticked: boolean
				getPurchase?: CommerceAdapter['getPurchase']
				upgradeFromPurchaseId?: string
				/** The one product with an upgrade to this one. */
				upgradesFrom?: string
			}) {
				const appAdapter: CommerceAdapter = {
					...createAppAdapter(),
					getDefaultCoupon: async () => null,
					getPurchase,
					availableUpgradesForProduct: async ([purchase]) =>
						purchase.productId === upgradesFrom ? [purchase] : [],
				}
				const pricing = await resolveLoggedInCheckoutPricing({
					adapter: appAdapter,
					handoffStore: {
						issue: async () => undefined,
						claim: async ({ nonceHash, userId }) => ({
							kind: 'acquired',
							claim: { nonceHash, claimId: 'claim-contract', userId },
						}),
						complete: async () => true,
						failRetryable: async () => true,
						failTerminal: async () => true,
					},
					verifiedUserId: USER_ID,
					checkoutParams: {
						productId,
						quantity: 1,
						country: 'TR',
						upgradeFromPurchaseId,
						...(ticked && { couponId: pppCoupons.get(0.7)!.id }),
					},
					checkoutHandoffToken: createCheckoutLoginHandoff({
						secret,
						country: 'TR',
						pppSelected: ticked,
						productId,
						quantity: 1,
						nonce: 'nonce-pricing-contract',
						now,
					}),
					browserSession: 'browser-contract',
					trustedCountry: 'TR',
					handoffSecret: secret,
					now,
				})
				if (pricing.kind !== 'ready') throw new Error('expected ready pricing')
				return { pricing, appAdapter }
			}

			it.each([
				{ ticked: false, total: '29900', candidate: 'base' },
				{ ticked: true, total: '8970', candidate: 'ppp' },
			])(
				'charges $total cents in Turkey when the regional price box is ticked: $ticked',
				async ({ ticked, total, candidate }) => {
					const { pricing, appAdapter } = await signIn({ ticked })
					const { payload } = await checkout({
						country: pricing.country,
						couponId: pricing.couponId,
						appAdapter,
					})
					expect(payload?.metadata).toMatchObject({
						expectedTotalCents: total,
						pricingCandidate: candidate,
					})
				},
			)

			it.each([
				['their own regional purchase', USER_ID, 'Restricted', 'small', 'TR'],
				['their own full purchase', USER_ID, 'Valid', 'small', 'US'],
				['a regional purchase without an upgrade', USER_ID, 'Restricted', 'loose', 'US'],
				["somebody else's regional purchase", 'user_other', 'Restricted', 'small', 'US'],
			])('upgrading %s', async (_, userId, status, prior, country) => {
				const { pricing } = await signIn({
					ticked: false,
					upgradeFromPurchaseId: 'purchase_prior',
					upgradesFrom: 'small',
					getPurchase: async (id) =>
						(id === 'purchase_prior'
							? { id, userId, status, productId: prior }
							: null) as never,
				})
				expect(pricing.country).toBe(country)
			})

			it.each([false, true])(
				'lifts the limit on their own regional purchase without a regional price (box ticked: %s)',
				async (ticked) => {
					const { pricing } = await signIn({
						ticked,
						upgradeFromPurchaseId: 'purchase_prior',
						getPurchase: async (id) =>
							({ id, userId: USER_ID, status: 'Restricted', productId }) as never,
					})
					expect(pricing).toMatchObject({ country: 'US', couponId: undefined })
				},
			)
		},
	)

	it('uses the current $99 alumni policy instead of Thailand PPP at $104.65', async () => {
		const { payload } = await checkout({
			country: 'TH',
			credit: { kind: 'exclusive', amount: 20000 },
		})

		expect(payload?.metadata).toMatchObject({
			country: 'TH',
			expectedTotalCents: '9900',
			pricingCandidate: 'credit',
			usedEntitlementCouponIds: CREDIT_SITE_COUPON_ID,
		})
		expect(payload?.metadata?.provenanceIds).toContain(CREDIT_SITE_COUPON_ID)
	})

	it.each<{ country: string; credit: Credit }>([
		{ country: 'US', credit: { kind: 'exclusive', amount: 20000 } },
		{ country: 'CZ', credit: { kind: 'exclusive', amount: 20000 } },
		{ country: 'US', credit: { kind: 'ordinary', amount: 2000 } },
		{ country: 'TR', credit: { kind: 'ordinary', amount: 2000 } },
	])(
		'prices $country with a switched-off $credit.kind credit as if there were none',
		async ({ country, credit }) => {
			const priceWith = async (held: Credit, status = 1) => {
				const adapter = createAppAdapter({ credit: held })
				const { calculatedPrice, appliedMerchantCoupon } =
					await formatPricesForProduct({
						ctx: paidCouponPricingView({
							...adapter,
							getDefaultCoupon: async () => null,
							getCoupon: async (id: string) => {
								const row = await adapter.getCoupon(id)
								return row ? { ...row, status } : row
							},
						}),
						productId: PRODUCT_ID,
						userId: USER_ID,
						country,
						quantity: 1,
					})
				return { calculatedPrice, coupon: appliedMerchantCoupon?.id }
			}
			const none = await priceWith({ kind: 'none' })
			expect(await priceWith(credit, 0)).toEqual(none)
			expect(await priceWith(credit)).not.toEqual(none)
		},
	)

	it.each([
		['merchant coupon', { merchantCouponId: 'merchant_ordinary_2000' }],
		['id', { usedCouponId: 'coupon_ordinary_2000' }],
	])('prices a credit from the account when only its %s is passed', async (_, named) => {
		const held = createAppAdapter({
			credit: { kind: 'ordinary', amount: 2000 },
		})
		const { calculatedPrice } = await formatPricesForProduct({
			ctx: {
				...held,
				getDefaultCoupon: async () => null,
				getMerchantCoupon: async (id) =>
					({
						...(await held.getMerchantCoupon(id)),
						type: 'special credit',
					}) as never,
			},
			productId: PRODUCT_ID,
			userId: USER_ID,
			country: 'US',
			quantity: 1,
			...named,
		})
		expect(calculatedPrice).toBe(279)
	})

	it('uses the alumni credit where PPP is unavailable', async () => {
		const { payload } = await checkout({
			country: 'US',
			credit: { kind: 'exclusive', amount: 20000 },
		})

		expect(payload?.metadata).toMatchObject({
			expectedTotalCents: '9900',
			pricingCandidate: 'credit',
			usedEntitlementCouponIds: CREDIT_SITE_COUPON_ID,
		})
	})

	it('preserves supported intro-sale plus ordinary-credit stacking', async () => {
		const { payments, payload } = await checkout({
			country: 'US',
			credit: { kind: 'ordinary', amount: 2000 },
		})

		expect(payload?.metadata).toMatchObject({
			expectedTotalCents: '17900',
			pricingCandidate: 'credit',
			usedEntitlementCouponIds: 'coupon_ordinary_2000',
		})
		expect(payments.createCoupon).toHaveBeenCalledWith(
			expect.objectContaining({ amount_off: 12000 }),
		)
		expect(payload?.discounts).toEqual([
			{ promotion_code: 'promo_contract' },
		])
	})

	it('refuses an accidental non-positive paid checkout before provider creation', async () => {
		const adapter = createAppAdapter({
			credit: { kind: 'ordinary', amount: 20000 },
		})
		await expect(
			formatPricesForProduct({
				ctx: adapter,
				productId: PRODUCT_ID,
				userId: USER_ID,
				country: 'US',
				quantity: 1,
				merchantCouponId: DEFAULT_MERCHANT_COUPON_ID,
				usedCouponId: DEFAULT_SITE_COUPON_ID,
				preferStacking: true,
				autoApplyPPP: true,
			}),
		).rejects.toThrow('pricing-total-not-positive')

		const payments = createPaymentsAdapter()
		const result = await stripeCheckout({
			params: {
				productId: PRODUCT_ID,
				userId: USER_ID,
				country: 'US',
				quantity: 1,
				bulk: false,
				cancelUrl: 'https://www.aihero.dev/cancel',
			},
			config: checkoutConfig(payments.adapter),
			adapter,
		})

		expect(result).toEqual({
			redirect: 'https://www.aihero.dev/checkout-error',
			status: 303,
		})
		expect(payments.createCheckoutSession).not.toHaveBeenCalled()
	})

	it('ships the changed PaymentsAdapter seam on StripePaymentAdapter', () => {
		const create: PaymentsAdapter['createCheckoutSession'] =
			StripePaymentAdapter.prototype.createCheckoutSession
		const expire: PaymentsAdapter['expireCheckoutSession'] =
			StripePaymentAdapter.prototype.expireCheckoutSession

		expect(typeof create).toBe('function')
		expect(typeof expire).toBe('function')
	})
})
