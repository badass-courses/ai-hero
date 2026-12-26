import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	calls: [] as string[],
	product: vi.fn(async (): Promise<unknown> => ({
		type: 'cohort', status: 1, fields: { state: 'published', visibility: 'unlisted' },
	})),
	authoritativePrice: vi.fn(),
	serverComputedCoupon: vi.fn(async (): Promise<unknown> => null),
	getMerchantCoupon: vi.fn(async (): Promise<unknown> => null),
	seatsTaken: vi.fn(async () => 0),
}))

vi.mock('@/db', () => ({
	courseBuilderAdapter: {
		authoritativePrice: mocks.authoritativePrice,
		getMerchantCoupon: mocks.getMerchantCoupon,
	},
	db: { query: {
		purchases: { findMany: vi.fn(async () => []) },
		products: { findFirst: mocks.product },
	} },
}))
vi.mock('@/db/schema', () => ({ purchases: {} }))
vi.mock('@/lib/seats-taken-query', async (importActual) => ({
	...(await importActual<typeof import('@/lib/seats-taken-query')>()),
	getSeatsTaken: mocks.seatsTaken,
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: vi.fn(async () => ({ session: null })),
}))
vi.mock('@/lib/purchase-disputes', () => ({
	isUserBlockedFromPurchasing: vi.fn(async () => false),
}))
vi.mock('@/coursebuilder/server-computed-checkout-coupon', () => ({
	resolveServerComputedCheckoutCoupon: mocks.serverComputedCoupon,
}))
vi.mock('@/coursebuilder/coursebuilder-request-authorization', () => ({
	protectCourseBuilderRequest: vi.fn(async (request: NextRequest) => {
		mocks.calls.push('authorize-coupons')
		return request
	}),
}))

import { protectCourseBuilderRequest } from '@/coursebuilder/coursebuilder-request-authorization'
import { PURCHASE_BLOCKED_ERROR_PATH } from '@/coursebuilder/purchase-block-checkout'
import {
	alreadyOwnPath,
	ENROLLMENT_CLOSED_PATH,
	INVALID_QUANTITY_PATH,
	REGIONAL_TEAM_NOT_ALLOWED_PATH,
	SOLD_OUT_PATH,
} from '@/lib/purchase-guardrails'
import { GIFT_COOKIE, sealGiftCookie } from '@/lib/c5-pricing/gift-cookie'
import { REGIONAL_UPGRADE_PATH } from '@/lib/c5-pricing/products'

import { AUTHORITATIVE_PPP_OFFER_ID } from '@coursebuilder/commerce/authoritative-price'

import { protectCommerceRequest } from './protect-commerce-request'

const VALID = [{ status: 'Valid', bulk: false }]
const RESTRICTED = [{ status: 'Restricted', bulk: false }]

const C5 = 'product-s00zs'
const C5_OWNED = alreadyOwnPath(C5)
const OTHER_OWNED = alreadyOwnPath('product-other')
const checkout = (productId: string, quantity = 1, couponId = 'forged') =>
	new NextRequest(
		`https://app.test/api/coursebuilder/checkout/stripe?productId=${productId}&priceId=price-1&quantity=${quantity}&couponId=${couponId}`,
		{ method: 'POST' },
	)

beforeEach(() => {
	mocks.calls = []
	vi.mocked(protectCourseBuilderRequest).mockClear()
	mocks.authoritativePrice.mockClear()
})

describe('protectCommerceRequest', () => {
	it.each([
		[1, 0, 'published', 'public'],
		[1, 1, 'deleted', 'public'],
		[2, 1, 'published', 'private'],
		[5, 1, 'draft', 'unlisted'],
		[1, 1, 'published', undefined],
	] as const)('refuses unavailable checkout (%i seats, %i, %s, %s)', async (quantity, status, state, visibility) => {
		mocks.product.mockResolvedValueOnce({ status, fields: { state, visibility } })
		const result = await protectCommerceRequest(checkout('ticket', quantity))
		expect(result.request).toBeInstanceOf(Response)
		expect((result.request as Response).status).toBe(303)
		expect(result.request.headers.get('location')).toBe(
			'https://app.test/subscribe/error?reason=product-unavailable',
		)
	})

	it.each([
		JSON.stringify({
			email: 'c5comp_customer@example.test',
			metadata: { code: 'batch-coupon-note' },
		}),
		new URLSearchParams({ email: 'c5comp_customer@example.test' }),
	])(
		'leaves reserved-looking non-selector checkout data alone',
		async (body) => {
			const input = new NextRequest(
				'https://app.test/api/coursebuilder/checkout/stripe',
				{ method: 'POST', body },
			)
			const result = await protectCommerceRequest(input)
			expect(result.request).toBe(input)
			expect(input.bodyUsed).toBe(false)
		},
	)

	it('leaves reserved-looking non-selector checkout query data alone', async () => {
		const input = new NextRequest(
			'https://app.test/api/coursebuilder/checkout/stripe?email=c5comp_customer%40example.test',
			{ method: 'POST' },
		)
		expect((await protectCommerceRequest(input)).request).toBe(input)
	})

	it.each(['coupon', 'code', 'couponId', 'usedCouponId'])(
		'refuses a reserved checkout query %s',
		async (key) => {
			const input = new NextRequest(
				`https://app.test/api/coursebuilder/checkout/stripe?${key}=c5comp_fixture`,
				{ method: 'POST' },
			)
			const { request } = await protectCommerceRequest(input)
			expect(request).toBeInstanceOf(Response)
			expect((request as Response).status).toBe(400)
			expect(protectCourseBuilderRequest).not.toHaveBeenCalled()
		},
	)

	it('refuses a reserved checkout form selector', async () => {
		const body = new URLSearchParams({ code: 'c5comp_fixture' })
		const input = new NextRequest(
			'https://app.test/api/coursebuilder/checkout/stripe',
			{ method: 'POST', body },
		)
		const { request } = await protectCommerceRequest(input)
		expect((request as Response).status).toBe(400)
		expect(protectCourseBuilderRequest).not.toHaveBeenCalled()
	})

	it('returns the quote notice signal without blocking the price request', async () => {
		vi.mocked(protectCourseBuilderRequest).mockImplementationOnce(
			async (request, options) => {
				options.onPaidCouponUsedUp?.()
				return request
			},
		)
		const result = await protectCommerceRequest(
			new NextRequest('https://app.test/api/coursebuilder/prices-formatted', {
				method: 'POST',
			}),
		)
		expect(result.request).toBeInstanceOf(NextRequest)
		expect(result.paidCouponUsedUp).toBe(true)
	})
	it('refuses a chargeback-blocked buyer before any coupon or pricing work', async () => {
		const isBlocked = vi.fn(async () => {
			mocks.calls.push('purchase-block')
			return true
		})
		const { request } = await protectCommerceRequest(checkout(C5), {
			session: async () => ({ userId: 'user-blocked' }),
			isBlocked,
		})
		expect(request).toBeInstanceOf(Response)
		const response = request as Response
		expect(response.status).toBe(303)
		expect(
			new URL(response.headers.get('location')!).pathname +
				new URL(response.headers.get('location')!).search,
		).toBe(PURCHASE_BLOCKED_ERROR_PATH)
		expect(mocks.calls).toEqual(['purchase-block'])
		expect(protectCourseBuilderRequest).not.toHaveBeenCalled()
		expect(mocks.authoritativePrice).not.toHaveBeenCalled()
	})

	it('runs the purchase block first, then coupon authorization, for a buyer it lets through', async () => {
		const { request, userId } = await protectCommerceRequest(checkout(C5), {
			session: async () => ({ userId: 'user-1' }),
			isBlocked: async () => {
				mocks.calls.push('purchase-block')
				return false
			},
		})
		expect(request).toBeInstanceOf(NextRequest)
		expect(userId).toBe('user-1')
		expect(mocks.calls).toEqual(['purchase-block', 'authorize-coupons'])
		expect(protectCourseBuilderRequest).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				verifiedUserId: 'user-1',
				authoritativeProductIds: expect.any(Set),
			}),
		)
	})

	it('sends a single-seat Restricted holder to support, not to a checkout error', async () => {
		const { request } = await protectCommerceRequest(checkout(C5), {
			session: async () => ({ userId: 'user-regional' }),
			isBlocked: async () => false,
			existingPurchases: async () => RESTRICTED,
		})
		expect(request).toBeInstanceOf(Response)
		const location = new URL((request as Response).headers.get('location')!)
		expect((request as Response).status).toBe(303)
		expect(location.pathname + location.search).toBe(REGIONAL_UPGRADE_PATH)
		expect(mocks.authoritativePrice).not.toHaveBeenCalled()
	})

	it('refuses a single-seat duplicate from a Valid holder on the guarded request', async () => {
		const { request } = await protectCommerceRequest(checkout(C5, 1), {
			session: async () => ({ userId: 'user-owner' }),
			isBlocked: async () => false,
			existingPurchases: async () => VALID,
		})
		const location = new URL((request as Response).headers.get('location')!)
		expect(location.pathname + location.search).toBe(C5_OWNED)
	})

	it('also refuses the duplicate on a non-authoritative cohort product', async () => {
		const { request } = await protectCommerceRequest(
			checkout('product-other', 1),
			{
				session: async () => ({ userId: 'user-owner' }),
				isBlocked: async () => false,
				existingPurchases: async () => VALID,
			},
		)
		const location = new URL((request as Response).headers.get('location')!)
		expect(location.pathname + location.search).toBe(OTHER_OWNED)
	})

	it('does not refuse a duplicate of an unguarded product type', async () => {
		mocks.product.mockResolvedValueOnce({
			type: 'membership', status: 1, fields: { state: 'published', visibility: 'public' },
		})
		const { request } = await protectCommerceRequest(
			checkout('product-ma254', 1),
			{
				session: async () => ({ userId: 'user-owner' }),
				isBlocked: async () => false,
				existingPurchases: async () => VALID,
			},
		)
		expect(request).toBeInstanceOf(NextRequest)
	})

	it.each([
		['Valid holder', VALID],
		['Restricted holder', RESTRICTED],
		['no purchases', []],
	])('lets a %s start a team checkout at quantity 2', async (_n, existing) => {
		const { request } = await protectCommerceRequest(checkout(C5, 2, 'none'), {
			session: async () => ({ userId: 'user-holder' }),
			isBlocked: async () => false,
			existingPurchases: async () => existing,
		})
		expect(request).toBeInstanceOf(NextRequest)
	})

	it('refuses the authoritative regional offer on a team order, never stripping it', async () => {
		const { request } = await protectCommerceRequest(
			checkout(C5, 5, AUTHORITATIVE_PPP_OFFER_ID),
			{
				session: async () => ({ userId: 'user-1' }),
				isBlocked: async () => false,
				existingPurchases: async () => [],
			},
		)
		const location = new URL((request as Response).headers.get('location')!)
		expect(location.pathname + location.search).toBe(
			REGIONAL_TEAM_NOT_ALLOWED_PATH,
		)
	})

	it('lets the authoritative regional offer through at quantity 1', async () => {
		const { request } = await protectCommerceRequest(
			checkout(C5, 1, AUTHORITATIVE_PPP_OFFER_ID),
			{
				session: async () => ({ userId: 'user-1' }),
				isBlocked: async () => false,
				existingPurchases: async () => [],
			},
		)
		expect(request).toBeInstanceOf(NextRequest)
	})

	it('refuses a server-computed PPP coupon on a team order (non-authoritative product)', async () => {
		mocks.serverComputedCoupon.mockResolvedValueOnce({
			id: 'mc-ppp',
			type: 'ppp',
		})
		vi.mocked(protectCourseBuilderRequest).mockImplementationOnce(
			async (request, options) => {
				// What the real protector does: drop the raw coupon, attach the server's.
				const url = new URL(request.url)
				url.searchParams.delete('couponId')
				const coupon = await options.resolveServerComputedMerchantCoupon?.({
					productId: 'product-other',
					quantity: 5,
					country: 'US',
				})
				if (coupon) url.searchParams.set('couponId', coupon.id)
				return new NextRequest(url, { method: 'POST' })
			},
		)
		const { request } = await protectCommerceRequest(
			checkout('product-other', 5, 'forged'),
			{
				session: async () => ({ userId: 'user-1' }),
				isBlocked: async () => false,
				existingPurchases: async () => [],
			},
		)
		const location = new URL((request as Response).headers.get('location')!)
		expect(location.pathname + location.search).toBe(
			REGIONAL_TEAM_NOT_ALLOWED_PATH,
		)
	})

	it('reads the final coupon: a raw regional coupon the protector dropped is not refused', async () => {
		vi.mocked(protectCourseBuilderRequest).mockImplementationOnce(
			async (request) => {
				const url = new URL(request.url)
				url.searchParams.delete('couponId')
				return new NextRequest(url, { method: 'POST' })
			},
		)
		const { request } = await protectCommerceRequest(
			checkout('product-other', 5, AUTHORITATIVE_PPP_OFFER_ID),
			{
				session: async () => ({ userId: 'user-1' }),
				isBlocked: async () => false,
				existingPurchases: async () => [],
			},
		)
		expect(request).toBeInstanceOf(NextRequest)
	})

	it('refuses a client-sent PPP merchant coupon the protector kept, on a team order of a non-authoritative product', async () => {
		mocks.getMerchantCoupon.mockResolvedValueOnce({
			id: 'mc-client',
			type: 'ppp',
		})
		const { request } = await protectCommerceRequest(
			checkout('product-other', 5, 'mc-client'),
			{
				session: async () => ({ userId: 'user-1' }),
				isBlocked: async () => false,
				existingPurchases: async () => [],
			},
		)
		expect(mocks.getMerchantCoupon).toHaveBeenCalledWith('mc-client')
		const location = new URL((request as Response).headers.get('location')!)
		expect(location.pathname + location.search).toBe(
			REGIONAL_TEAM_NOT_ALLOWED_PATH,
		)
	})

	it('lets a kept client coupon of another type through on a team order', async () => {
		mocks.getMerchantCoupon.mockResolvedValueOnce({
			id: 'mc-special',
			type: 'special',
		})
		const { request } = await protectCommerceRequest(
			checkout('product-other', 5, 'mc-special'),
			{
				session: async () => ({ userId: 'user-1' }),
				isBlocked: async () => false,
				existingPurchases: async () => [],
			},
		)
		expect(request).toBeInstanceOf(NextRequest)
	})

	it('reads the last value of a repeated quantity, as Course Builder does', async () => {
		const url = new URL(checkout(C5, 2, 'none').url)
		url.searchParams.append('quantity', '1')
		const { request } = await protectCommerceRequest(
			new NextRequest(url, { method: 'POST' }),
			{
				session: async () => ({ userId: 'user-owner' }),
				isBlocked: async () => false,
				existingPurchases: async () => VALID,
			},
		)
		const location = new URL((request as Response).headers.get('location')!)
		expect(location.pathname + location.search).toBe(C5_OWNED)
	})

	it('checks product availability but skips duplicate purchases on a team order', async () => {
		const existingPurchases = vi.fn(async () => VALID)
		mocks.product.mockClear()
		await protectCommerceRequest(checkout(C5, 5, 'none'), {
			session: async () => ({ userId: 'user-1' }),
			isBlocked: async () => false,
			existingPurchases,
		})
		expect(existingPurchases).not.toHaveBeenCalled()
		expect(mocks.product).toHaveBeenCalledOnce()
	})

	it('lets a server-computed bulk coupon through on a team order', async () => {
		mocks.serverComputedCoupon.mockResolvedValueOnce({
			id: 'mc-bulk',
			type: 'bulk',
		})
		vi.mocked(protectCourseBuilderRequest).mockImplementationOnce(
			async (request, options) => {
				const url = new URL(request.url)
				const coupon = await options.resolveServerComputedMerchantCoupon?.({
					productId: 'product-other',
					quantity: 5,
					country: 'US',
				})
				if (coupon) url.searchParams.set('couponId', coupon.id)
				return new NextRequest(url, { method: 'POST' })
			},
		)
		const { request } = await protectCommerceRequest(
			checkout('product-other', 5, 'none'),
			{
				session: async () => ({ userId: 'user-1' }),
				isBlocked: async () => false,
				existingPurchases: async () => [],
			},
		)
		expect(request).toBeInstanceOf(NextRequest)
	})

	it.each(['0', '-1', '2.5', '1e1', 'abc'])(
		'refuses quantity %s',
		async (quantity) => {
			const { request } = await protectCommerceRequest(
				checkout(C5, quantity as unknown as number),
				{
					session: async () => ({ userId: 'user-1' }),
					isBlocked: async () => false,
					existingPurchases: async () => [],
				},
			)
			const location = new URL((request as Response).headers.get('location')!)
			expect(location.pathname + location.search).toBe(INVALID_QUANTITY_PATH)
		},
	)

	it('sends an anonymous C5 checkout to sign in without creating a session', async () => {
		const { request } = await protectCommerceRequest(checkout(C5), {
			session: async () => ({}),
		})
		expect(request).toBeInstanceOf(Response)
		const location = new URL((request as Response).headers.get('location')!)
		expect((request as Response).status).toBe(303)
		expect(location.pathname).toBe('/subscribe/verify-login')
		expect(location.searchParams.get('productId')).toBe(C5)
		expect(mocks.authoritativePrice).not.toHaveBeenCalled()
	})

	describe('an order that names an upgrade', () => {
		const upgrade = (named: string, more = '') => {
			const input = checkout('product-ma254', 1, 'none')
			return new NextRequest(
				`${input.url}&upgradeFromPurchaseId=${named}${more}`,
				{ method: 'POST' },
			)
		}
		const loadPurchases = vi.fn(async () => [])

		it.each(['purchase-1', 'not-a-purchase'])(
			'sends someone signed out to sign in, whoever it belongs to (%s)',
			async (named) => {
				const { request } = await protectCommerceRequest(upgrade(named), {
					session: async () => ({}),
					existingPurchases: loadPurchases,
				})
				expect((request as Response).status).toBe(303)
				const location = new URL(
					(request as Response).headers.get('location')!,
				)
				expect(location.origin + location.pathname).toBe(
					'https://app.test/subscribe/verify-login',
				)
				expect(Object.fromEntries(location.searchParams)).toEqual({
					productId: 'product-ma254',
					priceId: 'price-1',
					quantity: '1',
					couponId: 'none',
					upgradeFromPurchaseId: named,
				})
				expect(loadPurchases).not.toHaveBeenCalled()
			},
		)

		it('leaves a signed-in buyer to Course Builder', async () => {
			const { request } = await protectCommerceRequest(upgrade('purchase-1'), {
				session: async () => ({ userId: 'user-1' }),
				isBlocked: async () => false,
				existingPurchases: async () => [
					{ id: 'purchase-1', status: 'Restricted', bulk: false },
				],
			})
			expect(request).toBeInstanceOf(NextRequest)
		})

		it('leaves an empty one, and a price request, alone', async () => {
			const session = async () => ({})
			expect(
				(await protectCommerceRequest(upgrade(''), { session })).request,
			).toBeInstanceOf(NextRequest)
			const prices = new NextRequest(
				'https://app.test/api/coursebuilder/prices-formatted?upgradeFromPurchaseId=purchase-1',
				{ method: 'POST' },
			)
			expect(
				(await protectCommerceRequest(prices, { session })).request,
			).toBeInstanceOf(NextRequest)
		})
	})

	it('leaves an anonymous checkout for any other product to Course Builder', async () => {
		const { request } = await protectCommerceRequest(
			checkout('product-ma254'),
			{
				session: async () => ({}),
			},
		)
		expect(request).toBeInstanceOf(NextRequest)
	})

	describe('enrollment', () => {
		const PAST = '2020-01-01T00:00:00.000Z'
		const FUTURE = '2100-01-01T00:00:00.000Z'
		const cohort = (fields: Record<string, unknown>) => ({
			type: 'cohort',
			status: 1,
			quantityAvailable: -1,
			fields: { state: 'published', visibility: 'public', ...fields },
		})
		const buyer = (existing: typeof VALID = []) => ({
			session: async () => ({ userId: 'user-1' }),
			isBlocked: async () => false,
			existingPurchases: async () => existing,
		})
		const destination = (request: NextRequest | Response) => {
			const url = new URL((request as Response).headers.get('location')!)
			return url.pathname + url.search
		}

		it('tells an owner they already have a closed cohort', async () => {
			mocks.product.mockResolvedValueOnce(cohort({ closeEnrollment: PAST }))
			const { request } = await protectCommerceRequest(
				checkout('product-other', 1, 'none'),
				buyer(VALID),
			)
			expect(destination(request)).toBe(OTHER_OWNED)
		})

		it('refuses a signed-out buyer before sign-in', async () => {
			mocks.product.mockResolvedValueOnce(cohort({ closeEnrollment: PAST }))
			const { request } = await protectCommerceRequest(
				checkout('product-other', 1, 'none'),
				{ session: async () => ({}) },
			)
			expect(destination(request)).toBe(ENROLLMENT_CLOSED_PATH)
		})

		// The hook reads the same product dates and verifies the gift itself. A
		// refusal here would shut out gift early access.
		it.each([
			['before opening', { openEnrollment: FUTURE }],
			['after closing', { closeEnrollment: PAST }],
		])(
			'leaves the dates of a hook-priced product to the hook (%s)',
			async (_, fields) => {
				mocks.product.mockResolvedValueOnce(cohort(fields))
				const { request } = await protectCommerceRequest(
					checkout(C5, 1, 'none'),
					buyer(),
				)
				expect(request).toBeInstanceOf(NextRequest)
			},
		)

		it('refuses a sold-out hook-priced product, and a gift does not get past it', async () => {
			const gift = sealGiftCookie(
				{
					v: 1,
					productId: C5,
					codeRef: 'fixture-gift',
					expiresAt: Date.parse(FUTURE),
				},
				'fixture-secret',
			)
			const buyWithGift = async (taken: number) => {
				mocks.product.mockResolvedValueOnce({
					...cohort({ openEnrollment: FUTURE }),
					quantityAvailable: 12,
				})
				mocks.seatsTaken.mockResolvedValueOnce(taken)
				const input = checkout(C5, 1, 'none')
				input.cookies.set(GIFT_COOKIE, gift)
				return (await protectCommerceRequest(input, buyer())).request
			}
			expect(destination(await buyWithGift(12))).toBe(SOLD_OUT_PATH)
			expect(mocks.authoritativePrice).not.toHaveBeenCalled()
			// With a seat left, the same request goes on to the hook.
			expect(await buyWithGift(11)).toBeInstanceOf(NextRequest)
		})

		it.each([
			'prices-formatted',
			'redeem',
			'claimed',
			'webhook/stripe',
			'transfer',
		])('never checks %s requests', async (path) => {
			mocks.product.mockClear()
			const { request } = await protectCommerceRequest(
				new NextRequest(
					`https://app.test/api/coursebuilder/${path}?productId=product-other`,
					{ method: 'POST' },
				),
				buyer(),
			)
			expect(request).toBeInstanceOf(NextRequest)
			expect(mocks.product).not.toHaveBeenCalled()
		})
	})
})
