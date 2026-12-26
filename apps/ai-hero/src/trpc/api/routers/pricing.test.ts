import { createHash } from 'node:crypto'
import { couponSchema } from '@coursebuilder/core/schemas'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
	const protectedMerchantCoupon = {
		id: 'merchant-prior-credit',
		identifier: 'stripe-prior-credit',
		merchantAccountId: 'merchant-account',
		type: 'special credit',
		status: 1,
		amountDiscount: 20_000,
		percentageDiscount: null,
	}
	const defaultMerchantCoupon = {
		id: 'merchant-intro',
		identifier: 'stripe-intro',
		merchantAccountId: 'merchant-account',
		type: 'special',
		status: 1,
		amountDiscount: 10_000,
		percentageDiscount: null,
	}
	const pppMerchantCoupon = {
		id: 'merchant-ppp-raw',
		type: 'ppp',
		status: 1,
		amountDiscount: null,
		percentageDiscount: 0.5,
	}
	const rawDeniedMerchantCoupons = [
		{
			id: 'merchant-special-raw',
			type: 'special',
			status: 1,
			amountDiscount: 5_000,
			percentageDiscount: null,
		},
		{
			id: 'merchant-bulk-raw',
			type: 'bulk',
			status: 1,
			amountDiscount: null,
			percentageDiscount: 0.2,
		},
		{
			id: 'merchant-stacked-raw',
			type: 'stacked',
			status: 1,
			amountDiscount: 15_000,
			percentageDiscount: null,
		},
		{
			id: 'merchant-upgrade-raw',
			type: 'upgrade',
			status: 1,
			amountDiscount: 15_000,
			percentageDiscount: null,
		},
		{
			id: 'merchant-credit-bulk-raw',
			type: 'special credit bulk',
			status: 1,
			amountDiscount: 20_000,
			percentageDiscount: null,
		},
	]
	const protectedCoupon = {
		id: 'coupon-prior-credit',
		merchantCouponId: protectedMerchantCoupon.id,
		restrictedToProductId: 'product-crash-course',
		fields: { exclusive: true },
		status: 1,
		expires: null,
		maxUses: -1,
		usedCount: 0,
	}
	const defaultCoupon = {
		id: 'coupon-intro',
		merchantCouponId: defaultMerchantCoupon.id,
		restrictedToProductId: 'product-crash-course',
		fields: {},
		status: 1,
		expires: null,
		maxUses: -1,
		usedCount: 0,
	}
	const expiredPublicCoupon = {
		...defaultCoupon,
		id: 'coupon-public-expired',
		expires: new Date('2020-01-01T00:00:00Z'),
	}
	const entitlement = {
		id: 'entitlement-prior-credit',
		userId: 'user-entitled',
		sourceType: 'COUPON',
		sourceId: protectedCoupon.id,
		entitlementType: 'entitlement-type-special-credit',
		deletedAt: null,
		expiresAt: null,
	}
	const getEntitlementsForUser = vi.fn()
	const adapter = {
		getMerchantCoupon: vi.fn(
			async (id: string) =>
				[
					protectedMerchantCoupon,
					defaultMerchantCoupon,
					pppMerchantCoupon,
					...rawDeniedMerchantCoupons,
				].find((coupon) => coupon.id === id) ?? null,
		),
		getCoupon: vi.fn(
			async (id: string) =>
				[protectedCoupon, defaultCoupon, expiredPublicCoupon].find(
					(coupon) => coupon.id === id,
				) ?? null,
		),
		getEntitlementTypeByName: vi.fn(async () => ({
			id: 'entitlement-type-special-credit',
		})),
		getEntitlementsForUser,
		getPurchasesForUser: vi.fn(async () => []),
		availableUpgradesForProduct: vi.fn(async () => []),
		getPriceForProduct: vi.fn(async () => ({ unitAmount: 299 })),
		getDefaultCoupon: vi.fn(async () => ({
			defaultCoupon,
			defaultMerchantCoupon,
		})),
		couponForIdOrCode: vi.fn(async () => null),
	}

	return {
		adapter,
		defaultCoupon,
		defaultMerchantCoupon,
		findProducts: vi.fn(),
		findSaleProduct: vi.fn(),
		commerce: vi.fn(),
		entitlement,
		formatPricesForProduct: vi.fn(),
		getEntitlementsForUser,
		getServerAuthSession: vi.fn(),
		protectedMerchantCoupon,
		pppMerchantCoupon,
		rawDeniedMerchantCoupons,
	}
})

vi.mock('@/db', () => ({
	courseBuilderAdapter: mocks.adapter,
	db: {
		query: {
			entitlementTypes: {
				findFirst: vi.fn(async () => ({
					id: 'entitlement-type-special-credit',
				})),
			},
			products: { findMany: mocks.findProducts, findFirst: mocks.findSaleProduct },
		},
	},
}))
vi.mock('@/db/schema', () => ({ entitlementTypes: { name: 'name' } }))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('next/headers', () => ({
	headers: vi.fn(async () => new Headers({ 'x-vercel-ip-country': 'US' })),
}))
vi.mock('drizzle-orm', () => ({ eq: vi.fn(() => true) }))
vi.mock('@coursebuilder/commerce', () => ({
	formatPricesForProduct: mocks.formatPricesForProduct,
}))
vi.mock('@coursebuilder/commerce/props-for-commerce', () => ({
	propsForCommerce: mocks.commerce,
}))

const couponTryRefused = vi.hoisted(() => vi.fn(async () => false))
vi.mock('@/lib/coupon-tries', () => ({ couponTryRefused }))

import { pricingRouter } from './pricing'

const caller = () =>
	pricingRouter.createCaller({
		db: null,
		session: null,
		ability: null,
		headers: new Headers(),
	} as never)

const ticket = {
	id: 'ticket',
	name: 'Ticket',
	createdAt: null,
	type: 'live',
	status: 1,
	fields: { slug: 'event', state: 'published', visibility: 'unlisted' },
}

beforeEach(() => {
	mocks.findProducts.mockResolvedValue([ticket])
	mocks.findSaleProduct.mockResolvedValue(ticket)
})

const formattedInput = {
	productId: 'product-crash-course',
	quantity: 1,
	merchantCoupon: {
		id: mocks.protectedMerchantCoupon.id,
		type: mocks.protectedMerchantCoupon.type,
	},
}

it.each([
	['draft', 'public'],
	['published', 'private'],
	['published', undefined],
])('withholds both pricing responses for %s / %s', async (state, visibility) => {
	mocks.getServerAuthSession.mockResolvedValue({ session: null })
	const hidden = { ...ticket, fields: { ...ticket.fields, state, visibility } }
	mocks.findProducts.mockResolvedValue([hidden])
	mocks.findSaleProduct.mockResolvedValue(hidden)
	await expect(caller().propsForCommerce({ productId: ticket.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
	await expect(caller().formatted({ ...formattedInput, productId: ticket.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

it.each([
	['anonymous', 'Valid', null, false],
	['other', 'Valid', null, false],
	['ticket', 'Refunded', null, false],
	['ticket', 'Valid', 'bulk', false],
	['ticket', 'Restricted', null, true],
	['ticket', 'Valid', null, true],
] as const)('sends only the workshop buy-box decision for %s / %s / %s', async (productId, status, bulkCouponId, owns) => {
	const anonymous = productId === 'anonymous'
	mocks.getServerAuthSession.mockResolvedValue({ session: anonymous ? null : { user: { id: 'viewer' } } })
	mocks.commerce.mockResolvedValueOnce({
		products: [],
		purchases: anonymous ? [] : [{ id: 'PRIVATE_RECEIPT', productId, status, bulkCouponId }],
	})
	const result = await caller().propsForCommerce({ productId: 'ticket' })
	const serialized = JSON.stringify(result)
	expect(serialized).not.toMatch(/purchases|PRIVATE_RECEIPT|productMap/)
	expect(result).toMatchObject({
		hasPurchasedCurrentProduct: owns,
		hasPurchaseRecord: productId === 'ticket',
	})
})

it.each([
	['a regional place', [['place', 'ticket', 'Restricted']], 'place'],
	['a regional place and a team', [['team', 'ticket', 'Valid', 'code'], ['place', 'ticket', 'Restricted']], 'place'],
	['a team at a regional price', [['team', 'ticket', 'Restricted', 'code']], undefined],
	['a place on an earlier course', [['earlier', 'earlier', 'Valid']], 'earlier'],
	['a team on an earlier course', [['team', 'earlier', 'Valid', 'code']], undefined],
	['a team, and a place on an earlier course', [['team', 'ticket', 'Valid', 'code'], ['earlier', 'earlier', 'Valid']], 'earlier'],
])('prices one seat as an upgrade only from their own place: %s', async (_, owned, upgradeFromPurchaseId) => {
	mocks.getServerAuthSession.mockResolvedValue({ session: { user: { id: 'viewer' } } })
	mocks.getEntitlementsForUser.mockResolvedValue([])
	mocks.adapter.getPurchasesForUser.mockResolvedValueOnce(
		owned.map(([id, productId, status, bulkCouponId = null]) => ({ id, productId, status, bulkCouponId })) as never,
	)
	mocks.adapter.availableUpgradesForProduct.mockResolvedValueOnce([
		{ upgradableFrom: { id: 'earlier' }, upgradableTo: { id: 'ticket' } },
	] as never)
	mocks.formatPricesForProduct.mockReset().mockResolvedValue({})
	await caller().formatted({ productId: 'ticket', quantity: 1 })
	expect(mocks.formatPricesForProduct.mock.calls[0]![0].upgradeFromPurchaseId).toBe(upgradeFromPurchaseId)
})

it('projects the products and purchases returned by pricing.propsForCommerce', async () => {
	mocks.getServerAuthSession.mockResolvedValue({ session: null })
	const product = {
		id: 'ticket',
		fields: { slug: 'event', location: 'PRIVATE_LOCATION' },
		resources: [{ resource: { fields: { body: 'PRIVATE_BODY' } } }],
	}
	mocks.commerce.mockResolvedValueOnce({
		products: [product],
		purchases: [{ product }],
	})
	const props = await caller().propsForCommerce({ productId: product.id })
	expect(props.products?.[0]).toMatchObject({ id: product.id, resources: [] })
	expect(JSON.stringify(props)).not.toContain('PRIVATE_')
})

it('returns only public product identity with a default coupon', async () => {
	mocks.getServerAuthSession.mockResolvedValue({ session: null })
	const product = {
		id: mocks.defaultCoupon.restrictedToProductId,
		name: 'Ticket',
		resources: ['event', 'cohort'].map((type) => ({
			resource: { type, fields: { attendeeInstructions: 'Private instructions' } },
		})),
	}
	mocks.findProducts.mockResolvedValue([product])

	expect(await caller().defaultCoupon()).toStrictEqual({
		...mocks.defaultCoupon,
		product: { id: product.id, name: product.name },
	})
})

describe('pricing.formatted exclusive coupon authorization', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.formatPricesForProduct.mockImplementation(async (input) => {
			const computedBulkCoupon = mocks.rawDeniedMerchantCoupons.find(
				(coupon) => coupon.type === 'bulk',
			)
			if (input.userId === 'user-ppp') {
				return {
					id: input.productId,
					calculatedPrice: 149.5,
					appliedMerchantCoupon: mocks.pppMerchantCoupon,
				}
			}
			if (input.quantity > 1) {
				return {
					id: input.productId,
					calculatedPrice: 500,
					appliedMerchantCoupon: computedBulkCoupon,
				}
			}
			return {
				id: input.productId,
				calculatedPrice:
					input.merchantCouponId === mocks.protectedMerchantCoupon.id
						? 99
						: 199,
				appliedMerchantCoupon:
					input.merchantCouponId === mocks.protectedMerchantCoupon.id
						? mocks.protectedMerchantCoupon
						: mocks.defaultMerchantCoupon,
			}
		})
	})

	it('returns the price without event resources or nested join details', async () => {
		mocks.getServerAuthSession.mockResolvedValue({ session: null })
		mocks.formatPricesForProduct.mockResolvedValueOnce({
			calculatedPrice: 199,
			resources: [{ resource: { id: 'PRIVATE_EVENT' } }],
			upgradedProduct: { fields: { location: 'PRIVATE_LOCATION' } },
		})
		const result = await caller().formatted(formattedInput)
		expect(result.calculatedPrice).toBe(199)
		expect(JSON.stringify(result)).not.toContain('PRIVATE_')
	})

	it('falls back to the $199 default for a logged-out replay', async () => {
		mocks.getServerAuthSession.mockResolvedValue({ session: null })
		mocks.getEntitlementsForUser.mockResolvedValue([])

		const result = await caller().formatted(formattedInput)

		expect(result.calculatedPrice).toBe(199)
		expect(mocks.formatPricesForProduct).toHaveBeenCalledWith(
			expect.objectContaining({
				merchantCouponId: mocks.defaultMerchantCoupon.id,
				userId: undefined,
			}),
		)
	})

	it('falls back to the $199 default for a non-entitled session user', async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'user-not-entitled' } },
		})
		mocks.getEntitlementsForUser.mockResolvedValue([])

		const result = await caller().formatted(formattedInput)

		expect(result.calculatedPrice).toBe(199)
		expect(mocks.formatPricesForProduct).toHaveBeenCalledWith(
			expect.objectContaining({
				merchantCouponId: mocks.defaultMerchantCoupon.id,
				userId: 'user-not-entitled',
			}),
		)
	})

	it.each(mocks.rawDeniedMerchantCoupons)(
		'strips a raw $type selector without site provenance',
		async (merchantCoupon) => {
			mocks.getServerAuthSession.mockResolvedValue({ session: null })
			mocks.getEntitlementsForUser.mockResolvedValue([])

			const result = await caller().formatted({
				productId: 'product-crash-course',
				quantity: 1,
				merchantCoupon: {
					id: merchantCoupon.id,
					type: merchantCoupon.type,
				},
			})

			expect(result.calculatedPrice).toBe(199)
			expect(mocks.formatPricesForProduct).toHaveBeenCalledWith(
				expect.objectContaining({
					merchantCouponId: mocks.defaultMerchantCoupon.id,
				}),
			)
		},
	)

	it('keeps a raw public selector with matching site provenance', async () => {
		mocks.getServerAuthSession.mockResolvedValue({ session: null })
		mocks.getEntitlementsForUser.mockResolvedValue([])

		const result = await caller().formatted({
			productId: 'product-crash-course',
			quantity: 1,
			couponId: 'coupon-intro',
			merchantCoupon: {
				id: mocks.defaultMerchantCoupon.id,
				type: mocks.defaultMerchantCoupon.type,
			},
		})

		expect(result.calculatedPrice).toBe(199)
		expect(mocks.formatPricesForProduct).toHaveBeenCalledWith(
			expect.objectContaining({
				merchantCouponId: mocks.defaultMerchantCoupon.id,
			}),
		)
	})

	it('prices a refused code like an unknown one', async () => {
		mocks.getServerAuthSession.mockResolvedValue({ session: null })
		mocks.getEntitlementsForUser.mockResolvedValue([])
		const quote = async (couponId: string) => {
			mocks.adapter.getCoupon.mockClear()
			mocks.formatPricesForProduct.mockClear()
			const result = await caller().formatted({
				productId: 'product-crash-course',
				quantity: 1,
				couponId,
			})
			const { ctx: _, ...priced } =
				mocks.formatPricesForProduct.mock.calls[0]?.[0]
			return { result, priced }
		}
		const unknown = await quote('coupon-never')

		couponTryRefused.mockResolvedValueOnce(true)
		const refused = await quote('coupon-public-expired')

		expect(couponTryRefused).toHaveBeenLastCalledWith('coupon-public-expired')
		expect(refused).toEqual(unknown)
		expect(mocks.adapter.getCoupon).not.toHaveBeenCalledWith(
			'coupon-public-expired',
		)
	})

	it('strips a raw bulk selector and keeps server-computed bulk pricing', async () => {
		mocks.getServerAuthSession.mockResolvedValue({ session: null })
		mocks.getEntitlementsForUser.mockResolvedValue([])
		const rawBulkCoupon = mocks.rawDeniedMerchantCoupons.find(
			(coupon) => coupon.type === 'bulk',
		)

		const result = await caller().formatted({
			productId: 'product-crash-course',
			quantity: 5,
			merchantCoupon: {
				id: rawBulkCoupon?.id as string,
				type: 'bulk',
			},
		})

		expect(result.appliedMerchantCoupon?.type).toBe('bulk')
		expect(mocks.formatPricesForProduct).toHaveBeenCalledWith(
			expect.objectContaining({
				merchantCouponId: mocks.defaultMerchantCoupon.id,
				quantity: 5,
			}),
		)
	})

	it('rejects an inactive public site coupon without a merchant selector', async () => {
		mocks.getServerAuthSession.mockResolvedValue({ session: null })
		mocks.getEntitlementsForUser.mockResolvedValue([])

		const result = await caller().formatted({
			productId: 'product-crash-course',
			quantity: 1,
			couponId: 'coupon-public-expired',
		})

		expect(result.calculatedPrice).toBe(199)
		expect(mocks.formatPricesForProduct).toHaveBeenCalledWith(
			expect.objectContaining({
				merchantCouponId: mocks.defaultMerchantCoupon.id,
				usedCouponId: 'coupon-intro',
			}),
		)
	})

	it('strips raw PPP and keeps server-revalidated PPP pricing', async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'user-ppp' } },
		})
		mocks.getEntitlementsForUser.mockResolvedValue([])

		const result = await caller().formatted({
			productId: 'product-crash-course',
			quantity: 1,
			merchantCoupon: {
				id: mocks.pppMerchantCoupon.id,
				type: mocks.pppMerchantCoupon.type,
			},
		})

		expect(result.appliedMerchantCoupon?.type).toBe('ppp')
		expect(mocks.formatPricesForProduct).toHaveBeenCalledWith(
			expect.objectContaining({
				merchantCouponId: mocks.defaultMerchantCoupon.id,
				userId: 'user-ppp',
			}),
		)
	})

	it('preserves the $99 path for the entitled session user', async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: mocks.entitlement.userId } },
		})
		mocks.getEntitlementsForUser.mockResolvedValue([mocks.entitlement])

		const result = await caller().formatted(formattedInput)

		expect(result.calculatedPrice).toBe(99)
		expect(mocks.formatPricesForProduct).toHaveBeenCalledWith(
			expect.objectContaining({
				merchantCouponId: mocks.protectedMerchantCoupon.id,
				usedCouponId: 'coupon-prior-credit',
				userId: mocks.entitlement.userId,
			}),
		)
	})

	it.each([0, 1])(
		'prices an evergreen coupon only below its purchase cap (%i uses)',
		async (usedCount) => {
			vi.useFakeTimers()
			vi.setSystemTime(new Date('2026-09-24T18:00:00.000Z'))
			try {
				const issueAt = '2026-09-24T16:00:00.000Z'
				const expiresAt = '2026-09-29T06:59:59.000Z'
				const journeyId = 'evergreen-offer:drovr:contact-smoke-1'
				const idempotencyKey = `${journeyId}:coupon.issue`
				const couponId = `eoj-coupon:${createHash('sha256').update(idempotencyKey).digest('hex')}`
				const merchant = {
					id: 'merchant-evergreen',
					type: 'special',
					status: 1,
					amountDiscount: 10_000,
				}
				const row = couponSchema.parse({
					id: couponId,
					code: null,
					organizationId: null,
					createdAt: new Date(issueAt),
					expires: new Date(expiresAt),
					fields: {
						exclusive: true,
						evergreenOffer: {
							format: 1,
							issue: {
								type: 'IssueCoupon',
								idempotencyKey,
								journeyId,
								contactId: 'contact-smoke-1',
								issueAt,
								expiresAt,
								terms: {
									productId: 'product-ma254',
									currency: 'USD',
									amountOffCents: 10_000,
									maxUses: 1,
									exclusive: true,
								},
								deadlineTimeZone: {
									type: 'BrowserEntryHeader',
									headerName: 'x-vercel-ip-timezone',
									timeZone: 'America/Los_Angeles',
									capturedAt: issueAt,
								},
							},
							binding: { type: 'AwaitingVerifiedUser' },
						},
					},
					maxUses: 1,
					default: false,
					merchantCouponId: merchant.id,
					status: 1,
					usedCount: 0,
					percentageDiscount: null,
					amountDiscount: 10_000,
					restrictedToProductId: 'product-ma254',
				})
				// The production adapter parses with this schema: NULL becomes zero.
				expect(row.percentageDiscount).toBe(0)
				mocks.getServerAuthSession.mockResolvedValue({ session: null })
				// This one-shot fixture uses the wider real adapter shape rather than
				// the narrow public/default fixtures inferred by this test's mocks.
				mocks.adapter.getCoupon.mockResolvedValueOnce({
					...row,
					usedCount,
					paidCouponUsedUp: usedCount > 0,
				} as never)
				mocks.adapter.getMerchantCoupon.mockResolvedValueOnce({
					...merchant,
					percentageDiscount: null,
				} as never)
				mocks.adapter.getDefaultCoupon.mockResolvedValueOnce(null as never)
				mocks.adapter.couponForIdOrCode.mockResolvedValueOnce(
					usedCount
						? null
						: ({
								...row,
								merchantCoupon: merchant,
							} as never),
				)
				mocks.formatPricesForProduct.mockImplementationOnce(async (input) => ({
					id: input.productId,
					calculatedPrice: input.merchantCouponId === merchant.id ? 199 : 299,
					usedCouponId: input.usedCouponId ?? null,
					appliedMerchantCoupon:
						input.merchantCouponId === merchant.id ? merchant : null,
				}))

				const result = caller().formatted({
					productId: 'product-ma254',
					quantity: 1,
					couponId,
				})
				if (usedCount) {
					await expect(result).resolves.toMatchObject({
						calculatedPrice: 299,
						paidCouponUsedUp: true,
						appliedMerchantCoupon: null,
					})
					return
				}
				const price = await result
				expect(price.calculatedPrice).toBe(199)
				expect(price.usedCouponId).toBe(couponId)
				expect(price.appliedMerchantCoupon?.id).toBe(merchant.id)
				expect(mocks.formatPricesForProduct).toHaveBeenCalledWith(
					expect.objectContaining({
						merchantCouponId: merchant.id,
						usedCouponId: couponId,
					}),
				)
			} finally {
				vi.useRealTimers()
			}
		},
	)
})
