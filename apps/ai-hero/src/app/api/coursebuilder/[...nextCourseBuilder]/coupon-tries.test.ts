import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Mounts the real Course Builder route. A refused code must get the same answer
// as a code that has never existed.

const mocks = vi.hoisted(() => {
	const known = {
		id: 'coupon_known',
		merchantCouponId: 'merchant-public',
		restrictedToProductId: 'product-test',
		fields: {},
		status: 1,
		expires: null,
		maxUses: -1,
		usedCount: 0,
		isValid: true,
	}
	const read = async (key?: string) => (key === known.id ? known : null)
	return {
		known,
		refused: new Set<unknown>(),
		adapter: {
			getUserByEmail: vi.fn(async () => null),
			getUserById: vi.fn(async () => ({ id: 'u', email: 'a@example.test' })),
			getProduct: vi.fn(async () => null),
			getMerchantCoupon: vi.fn(async (id: string) =>
				id === known.merchantCouponId ? { id, type: 'special', status: 1 } : null,
			),
			getCoupon: vi.fn(read),
			couponForIdOrCode: vi.fn(
				async (input: { couponId?: string; code?: string }) =>
					(await read(input.couponId)) ?? (await read(input.code)),
			),
			redeemFullPriceCoupon: vi.fn(async (input: { couponId?: string }) =>
				(await read(input.couponId))
					? {
							purchase: { id: 'purchase-1', userId: 'u', productId: 'p' },
							redeemingForCurrentUser: false,
						}
					: null,
			),
		},
	}
})
const nextHeaders = vi.hoisted(() => () => ({
	headers: async () => new Headers(),
	cookies: async () => ({ get: () => undefined }),
}))

vi.mock('@/lib/coupon-tries', () => ({
	couponTryRefused: async (key: unknown) => mocks.refused.has(key),
}))
vi.mock('@/db', () => ({
	db: {},
	courseBuilderAdapter: mocks.adapter,
	rawCourseBuilderAdapter: mocks.adapter,
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: vi.fn() } }))
vi.mock('@/server/auth', () => ({
	authOptions: {},
	getServerAuthSession: async () => ({ session: null, ability: null }),
}))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('next/headers', nextHeaders)
vi.mock('next/headers.js', nextHeaders)

import { protectCourseBuilderRequest } from '@/coursebuilder/coursebuilder-request-authorization'
import { getCouponForCode, propsForCommerce } from '@/lib/coupon-display'

import { POST } from './route'

const base = 'https://example.test/api/coursebuilder'
const post = (path: string, body: unknown) =>
	new NextRequest(`${base}/${path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	})

/** Run it for a refused real code and for an unknown one; codes masked. */
async function bothAnswers(run: (code: string) => Promise<unknown>) {
	const answer = async (code: string) =>
		JSON.stringify((await run(code)) ?? null).replaceAll(code, '<code>')
	const allowed = await answer(mocks.known.id)
	mocks.refused.add(mocks.known.id)
	return {
		allowed,
		refused: await answer(mocks.known.id),
		unknown: await answer('coupon_never'),
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.refused.clear()
})

describe('redeem', () => {
	it.each(['redeem', 'redeem/coupon', 'redeem/prices-formatted'])(
		'answers a refused code on %s like an unknown one',
		async (path) => {
			const { allowed, refused, unknown } = await bothAnswers(async (code) => {
				const response = await POST(
					post(path, {
						email: 'seat@example.test',
						couponId: code,
						productIds: ['product-test'],
						sendEmail: false,
					}),
				)
				return [response.status, await response.text()]
			})
			expect(allowed).toContain('purchase-1')
			expect(refused).toContain('coupon-is-invalid')
			expect(refused).toBe(unknown)
		},
	)
})

const protect = async (request: NextRequest) => {
	const result = await protectCourseBuilderRequest(request, {
		adapter: mocks.adapter as never,
	})
	return result
}

describe('pricing and checkout', () => {
	it.each(['couponId', 'code'])(
		'drops a refused %s before the price is worked out',
		async (key) => {
			const request = () =>
				post('prices-formatted', {
					productId: 'product-test',
					quantity: 1,
					[key]: mocks.known.id,
				})
			expect(await (await protect(request())).json()).toHaveProperty(key)
			mocks.refused.add(mocks.known.id)
			vi.clearAllMocks()
			expect(await (await protect(request())).json()).toEqual({
				productId: 'product-test',
				quantity: 1,
			})
			expect(mocks.adapter.getCoupon).not.toHaveBeenCalled()
		},
	)

	it('checks a second code sent beside a good one', async () => {
		mocks.refused.add('coupon_second')
		const result = await protect(
			post('prices-formatted', {
				productId: 'product-test',
				quantity: 1,
				couponId: mocks.known.id,
				code: 'coupon_second',
			}),
		)
		const body = await result.json()
		expect(body.couponId).toBe(mocks.known.id)
		expect(body).not.toHaveProperty('code')
	})

	it.each(['usedCouponId', 'code'])(
		'drops a refused %s before checkout',
		async (key) => {
			const request = () =>
				post(
					`checkout/stripe?productId=product-test&quantity=1&${key}=${mocks.known.id}`,
					{},
				)
			const allowed = await protect(request())
			expect(allowed.nextUrl.searchParams.get(key)).toBe(mocks.known.id)
			mocks.refused.add(mocks.known.id)
			vi.clearAllMocks()
			const refused = await protect(request())
			expect(refused.nextUrl.searchParams.has(key)).toBe(false)
			expect(mocks.adapter.getCoupon).not.toHaveBeenCalled()
		},
	)
})

describe('pages', () => {
	it('answers a refused code like an unknown one', async () => {
		const { allowed, refused, unknown } = await bothAnswers((code) =>
			getCouponForCode(code, [], mocks.adapter as never),
		)
		expect(allowed).toContain('isRedeemable')
		expect(refused).toBe(unknown)
	})

	it.each(['code', 'coupon'])('covers ?%s=', async (param) => {
		const { allowed, refused, unknown } = await bothAnswers((code) =>
			propsForCommerce(
				{ query: { [param]: code }, userId: undefined, products: [] },
				mocks.adapter as never,
			),
		)
		expect(allowed).toContain('couponFromCode')
		expect(refused).toBe(unknown)
	})
})
