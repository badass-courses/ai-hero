import { createHash } from 'node:crypto'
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
		/** The database query for a seat the person already has. */
		heldSeat: vi.fn(async (): Promise<object[]> => []),
		/** Digests of the codes Redis has no place for. */
		refused: new Set<unknown>(),
		taken: vi.fn(),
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
	headers: async () => new Headers({ 'x-real-ip': '203.0.113.10' }),
	cookies: async () => ({ get: () => undefined }),
}))

vi.mock('@/server/redis-client', () => ({
	redis: {
		eval: async (_script: string, _keys: string[], args: unknown[]) => {
			mocks.taken()
			return mocks.refused.has(args[3]) ? 0 : 1
		},
		zrem: async () => 1,
	},
}))
vi.mock('@/db/client', () => ({
	db: {
		select: () => ({
			from: () => ({ where: () => ({ limit: async () => [{}] }) }),
		}),
	},
}))
vi.mock('@/db', () => ({
	db: {
		select: () => {
			const query: object = new Proxy(
				{},
				{ get: (_, key) => (key === 'orderBy' ? mocks.heldSeat : () => query) },
			)
			return query
		},
	},
	courseBuilderAdapter: mocks.adapter,
	rawCourseBuilderAdapter: mocks.adapter,
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: vi.fn() } }))
const signedIn = vi.hoisted(() => ({ session: null as object | null }))
vi.mock('@/server/auth', () => ({
	authOptions: {},
	getServerAuthSession: async () => ({ ...signedIn, ability: null }),
}))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('next/headers', nextHeaders)
vi.mock('next/headers.js', nextHeaders)

import { protectCourseBuilderRequest } from '@/coursebuilder/coursebuilder-request-authorization'
import { BROWSER_COMP_CLAIM } from '@/lib/coupon-batches/namespace'
import { getCouponForCode, propsForCommerce } from '@/lib/coupon-display'

import { POST } from './route'

const refuse = (code: string) =>
	mocks.refused.add(createHash('sha256').update(code).digest('hex'))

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
	refuse(mocks.known.id)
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

	const redeem = (couponId: unknown) =>
		POST(
			post('redeem/coupon', {
				email: 'seat@example.test',
				couponId,
				productIds: ['product-test'],
				sendEmail: false,
			}),
		)

	it.each([
		['access', { access: 'row' }, 'team-seat-redemption-already-claimed'],
		['no access yet', { access: null }, 'team-seat-access-not-ready'],
	])(
		'tells someone who holds a seat on a full code: %s',
		async (_name, seat, message) => {
			mocks.adapter.redeemFullPriceCoupon.mockResolvedValueOnce(null)
			mocks.heldSeat.mockResolvedValueOnce([
				{ ...seat, email: 'seat@example.test' },
			])
			const response = await redeem(mocks.known.id)
			expect(await response.json()).toMatchObject({
				purchase: null,
				error: { message },
			})
		},
	)

	it.each([
		['somebody signed in', { user: { id: 'me', email: 'me@example.test' } }],
		['nobody signed in', null],
	])('tells the claim who is asking: %s', async (_name, session) => {
		signedIn.session = session
		try {
			await redeem(mocks.known.id)
		} finally {
			signedIn.session = null
		}
		expect(mocks.adapter.redeemFullPriceCoupon).toHaveBeenCalledWith(
			expect.objectContaining({
				email: 'seat@example.test',
				currentUserId: session?.user.id,
			}),
		)
	})

	it('does not read a code sent inside a list', async () => {
		const response = await redeem([mocks.known.id])
		expect(response.status).toBe(400)
		for (const [input] of mocks.adapter.redeemFullPriceCoupon.mock.calls)
			expect(input.couponId).toEqual(expect.stringMatching(/^coupon_[0-9a-z]{16}$/))
	})

	it('does not count the private claim marker', async () => {
		await redeem(BROWSER_COMP_CLAIM)
		expect(mocks.taken).not.toHaveBeenCalled()
	})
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
			refuse(mocks.known.id)
			vi.clearAllMocks()
			expect(await (await protect(request())).json()).toEqual({
				productId: 'product-test',
				quantity: 1,
			})
			expect(mocks.adapter.getCoupon).not.toHaveBeenCalled()
		},
	)

	it('does not read a refused ?code= on the prices route', async () => {
		const request = () =>
			post(`prices-formatted?code=${mocks.known.id}`, {
				productId: 'product-test',
				quantity: 1,
			})
		await protect(request())
		expect(mocks.adapter.getCoupon).toHaveBeenCalledWith(mocks.known.id)
		refuse(mocks.known.id)
		mocks.adapter.getCoupon.mockClear()
		await protect(request())
		expect(mocks.adapter.getCoupon).not.toHaveBeenCalled()
	})

	it.each(['couponId', 'code'])('drops a %s sent inside a list', async (key) => {
		const result = await protect(
			post('prices-formatted', {
				productId: 'product-test',
				quantity: 1,
				[key]: [mocks.known.id],
			}),
		)
		expect(await result.json()).not.toHaveProperty(key)
		expect(mocks.adapter.getCoupon).not.toHaveBeenCalled()
	})

	it('checks a second code sent beside a good one', async () => {
		refuse('coupon_second')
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
			refuse(mocks.known.id)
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

	it.each([[['coupon_known']], [{ id: 'coupon_known' }], [7]])(
		'answers nothing for %j',
		async (code) => {
			// Browsers call this directly, so it stops before touching the adapter.
			const untouchable = new Proxy(mocks.adapter, {
				get: () => expect.unreachable(),
				ownKeys: () => expect.unreachable(),
				getPrototypeOf: () => expect.unreachable(),
			})
			expect(
				await getCouponForCode(code as never, [], untouchable as never),
			).toBeUndefined()
			const props = await propsForCommerce(
				{ query: { code: code as never }, userId: undefined, products: [] },
				mocks.adapter as never,
			)
			expect(props).not.toHaveProperty('couponFromCode')
			expect(mocks.adapter.getCoupon).not.toHaveBeenCalled()
		},
	)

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
