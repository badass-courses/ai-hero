import { selectorDigest } from '@/lib/coupon-batches/selector'
import { REDEEM_VISITOR_HEADER, redeemVisitor } from '@/lib/redeem-visitor'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { redeemFullPriceCoupon } from '@coursebuilder/commerce-next/utils/redeem-full-price-coupon'

import { newCouponId } from './coupon-id'
import { couponTryRefused } from './coupon-tries'

const state = vi.hoisted(() => ({
	headers: undefined as Headers | undefined,
	rows: new Set<string>(),
	used: new Map<string, number>(),
	keys: new Set<string>(),
	redis: 'up' as 'up' | 'down' | 'slow',
	db: 'up' as 'up' | 'down',
	warn: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
}))

const redisCall = vi.hoisted(() => async <T>(run: () => T): Promise<T> => {
	if (state.redis === 'down') throw new Error('redis is down')
	if (state.redis === 'slow') return new Promise<T>(() => {})
	return run()
})

vi.mock('next/headers', () => ({
	headers: async () => {
		if (!state.headers) throw new Error('outside a request scope')
		return state.headers
	},
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/server/logger', () => ({
	log: { warn: state.warn, error: state.error, info: state.info },
}))
vi.mock('@/server/redis-client', () => ({
	redis: {
		set: (key: string) =>
			redisCall(() => {
				if (state.keys.has(key)) return null
				state.keys.add(key)
				return 'OK'
			}),
	},
}))
vi.mock('@upstash/ratelimit', () => ({
	Ratelimit: class {
		static slidingWindow = (tokens: number) => tokens
		tokens: number
		constructor(options: { limiter: number }) {
			this.tokens = options.limiter
		}
		getRemaining = (id: string) =>
			redisCall(() => Math.max(0, this.tokens - (state.used.get(id) ?? 0)))
		limit = (id: string) =>
			redisCall(() => {
				const used = state.used.get(id) ?? 0
				if (used >= this.tokens) return { success: false, remaining: 0 }
				state.used.set(id, used + 1)
				return { success: true, remaining: this.tokens - used - 1 }
			})
	},
}))
vi.mock('@/db/client', () => ({
	db: {
		select: () => ({
			from: () => ({
				where: (condition: never) => ({
					limit: async () => {
						if (state.db === 'down') throw new Error('database is down')
						const { params } = new MySqlDialect().sqlToQuery(condition)
						const found = params.find((value) => state.rows.has(String(value)))
						return found ? [{ id: found }] : []
					},
				}),
			}),
		}),
	},
}))

const visitor = (address: string) =>
	new Headers({ 'x-real-ip': address, 'user-agent': 'test' })
const SERVER = '198.51.100.7'
const OFFICE = '203.0.113.10'
const OTHER = '203.0.113.99'

const tryUnknown = async (count: number, prefix = 'nope') => {
	const answers: boolean[] = []
	for (let i = 0; i < count; i++)
		answers.push(await couponTryRefused(`${prefix}-${i}`))
	return answers
}

/** Run the real redeem action and return the request our route would get. */
async function redeemThroughOurServer(couponId: string) {
	let sent: Headers | undefined
	vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
		sent = new Headers(init.headers)
		return Response.json({ purchase: {} })
	})
	await redeemFullPriceCoupon({
		email: 'seat@example.test',
		couponId,
		productIds: [],
	})
	vi.unstubAllGlobals()
	sent!.set('x-real-ip', SERVER)
	sent!.set('user-agent', 'node')
	return sent!
}

beforeEach(() => {
	vi.clearAllMocks()
	vi.stubEnv('NEXTAUTH_SECRET', 'test-only')
	vi.stubEnv('NEXT_PUBLIC_URL', 'https://example.test')
	state.headers = visitor(OFFICE)
	state.rows = new Set(['coupon_team'])
	state.used.clear()
	state.keys.clear()
	state.redis = 'up'
	state.db = 'up'
})
afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})

describe('a team claiming from one address', () => {
	it('lets all 300 seats through, direct or through our server', async () => {
		const direct = await Promise.all(
			Array.from({ length: 300 }, () => couponTryRefused('coupon_team')),
		)
		expect(direct).toEqual(Array(300).fill(false))

		state.headers = await redeemThroughOurServer('coupon_team')
		const relayed = await Promise.all(
			Array.from({ length: 300 }, () => couponTryRefused('coupon_team')),
		)
		expect(relayed).toEqual(Array(300).fill(false))
		expect(state.used.size).toBe(0)
		expect(state.warn).not.toHaveBeenCalled()
		// Let through because the code exists, not because a check failed.
		expect(state.error).not.toHaveBeenCalled()
	})

	it('counts one bad link once, however many people open it', async () => {
		for (let i = 0; i < 300; i++)
			expect(await couponTryRefused('coupon_mistyped')).toBe(false)
		expect(state.used.get(OFFICE)).toBe(1)
		expect(await couponTryRefused('coupon_team')).toBe(false)
	})
})

it('refuses every code after 20 unknown ones and warns once, without a code', async () => {
	expect(await tryUnknown(20)).toEqual(Array(20).fill(false))
	expect(await tryUnknown(5, 'more')).toEqual(Array(5).fill(true))
	expect(await couponTryRefused('coupon_team')).toBe(true)
	expect(state.warn.mock.calls).toEqual([
		[
			'coupon.unknown_code_limit_reached',
			{ unknownCodes: 20, windowMinutes: 10 },
		],
	])

	state.headers = visitor(OTHER)
	expect(await couponTryRefused('coupon_team')).toBe(false)
})

it('finds a private comp by its digest', async () => {
	const code = `c5comp_${'a'.repeat(40)}`
	state.rows = new Set([selectorDigest(code)!])
	await couponTryRefused(code)
	await couponTryRefused(selectorDigest(code)!)
	expect(state.used.size).toBe(0)
	await couponTryRefused(`c5comp_${'b'.repeat(40)}`)
	expect(state.used.get(OFFICE)).toBe(1)
})

describe('whose address counts', () => {
	it('counts the visitor, not our server, for a relayed redemption', async () => {
		const relayed = await redeemThroughOurServer('nope')
		expect(redeemVisitor(relayed)).toBe(OFFICE)
		state.headers = relayed
		await tryUnknown(20)
		expect([...state.used]).toEqual([[OFFICE, 20]])

		state.headers = visitor(OTHER)
		state.headers = await redeemThroughOurServer('coupon_team')
		expect(await couponTryRefused('coupon_team')).toBe(false)
	})

	it('counts nobody when our server had no address to pass on', async () => {
		state.headers = new Headers()
		state.headers = await redeemThroughOurServer('nope')
		expect(redeemVisitor(state.headers)).toBe('')
		await tryUnknown(30)
		expect(state.used.size).toBe(0)
	})

	it.each([
		['made up', () => `9999999999999.${'0'.repeat(64)}.${OTHER}`],
		['malformed', () => 'x'],
		[
			'moved to another address',
			(real: string) => real.replace(OFFICE, OTHER),
		],
	])('ignores a visitor header that is %s', async (_name, forge) => {
		const real = (await redeemThroughOurServer('nope')).get(
			REDEEM_VISITOR_HEADER,
		)!
		state.headers = visitor(SERVER)
		state.headers.set(REDEEM_VISITOR_HEADER, forge(real))
		state.headers.set('user-agent', 'node')
		await couponTryRefused('nope')
		expect([...state.used.keys()]).toEqual([SERVER])
	})

	it('ignores a stale visitor header', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const relayed = await redeemThroughOurServer('nope')
		vi.setSystemTime(Date.now() + 6 * 60 * 1000)
		expect(redeemVisitor(relayed)).toBeNull()
	})

	it('counts nobody outside a request or without a real address', async () => {
		state.headers = undefined
		await tryUnknown(30)
		state.headers = new Headers()
		await tryUnknown(30)
		expect(state.used.size).toBe(0)
	})
})

describe('when something is down', () => {
	it.each(['down', 'slow'] as const)(
		'lets the visitor through when Redis is %s',
		async (redis) => {
			state.used.set(OFFICE, 20)
			state.redis = redis
			const started = Date.now()
			expect(await couponTryRefused('coupon_team')).toBe(false)
			expect(Date.now() - started).toBeLessThan(1500)
			expect(state.error.mock.calls).toEqual([
				[
					'coupon.unknown_code_limit_failed',
					{ reason: redis === 'slow' ? 'timeout' : 'unavailable' },
				],
			])
		},
	)

	it('lets the visitor through when the database is down', async () => {
		state.db = 'down'
		expect(await couponTryRefused('coupon_team')).toBe(false)
		expect(state.used.size).toBe(0)
		expect(state.error).toHaveBeenCalledOnce()
	})
})

it.each([undefined, null, '', ['a', 'b'], 7])('ignores %j', async (key) => {
	expect(await couponTryRefused(key)).toBe(false)
	expect(state.used.size).toBe(0)
})

it('makes coupon ids with 16 random characters', () => {
	const ids = Array.from({ length: 1000 }, newCouponId)
	for (const id of ids) expect(id).toMatch(/^coupon_[0-9a-z]{16}$/)
	expect(new Set(ids).size).toBe(1000)
})
