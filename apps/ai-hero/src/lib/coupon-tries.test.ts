import { BROWSER_COMP_CLAIM } from '@/lib/coupon-batches/namespace'
import { newSelector, selectorDigest } from '@/lib/coupon-batches/selector'
import { deriveCouponIds } from '@/lib/coupon-mint'
import { REDEEM_VISITOR_HEADER, redeemVisitor } from '@/lib/redeem-visitor'
import { semanticCouponId } from '@/lib/subscriber-marketing/evergreen-offer-journey/coupon-authority'
import { couponTriesStore } from '@/test/coupon-tries-store'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { redeemFullPriceCoupon } from '@coursebuilder/commerce-next/utils/redeem-full-price-coupon'

import { isLongRandomCode, newCouponId } from './coupon-id'
import { couponTryRefused } from './coupon-tries'

const state = vi.hoisted(() => ({
	headers: undefined as Headers | undefined,
	rows: new Set<string>(),
	reads: 0,
	redis: 'up' as 'up' | 'down' | 'slow',
	db: 'up' as 'up' | 'down',
	store: undefined as
		| import('@/test/coupon-tries-store').CouponTriesStore
		| undefined,
	warn: vi.fn(),
	error: vi.fn(),
}))

const redisCall = vi.hoisted(() => async <T>(run: () => Promise<T>): Promise<T> => {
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
	log: { warn: state.warn, error: state.error, info: vi.fn() },
}))
vi.mock('@/server/redis-client', () => ({
	redis: {
		eval: (script: string, keys: string[], args: (string | number)[]) =>
			redisCall(() => state.store!.eval(script, keys, args)),
		zrem: (key: string, member: string) =>
			redisCall(() => state.store!.zrem(key, member)),
	},
}))
vi.mock('@/db/client', () => ({
	db: {
		select: () => ({
			from: () => ({
				where: (condition: never) => ({
					limit: async () => {
						state.reads++
						await new Promise((resolve) => setImmediate(resolve))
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

const store = couponTriesStore()
state.store = store

const visitor = (address: string) =>
	new Headers({ 'x-real-ip': address, 'user-agent': 'test' })
const SERVER = '198.51.100.7'
const OFFICE = '203.0.113.10'
const OTHER = '203.0.113.99'
const TEAM_CODE = 'coupon_team'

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

beforeEach(async () => {
	vi.clearAllMocks()
	vi.stubEnv('NEXTAUTH_SECRET', 'test-only')
	vi.stubEnv('NEXT_PUBLIC_URL', 'https://example.test')
	state.headers = visitor(OFFICE)
	state.rows = new Set([TEAM_CODE])
	state.reads = 0
	state.redis = 'up'
	state.db = 'up'
	await store.clear()
})
afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})

describe('a team on one address', () => {
	it('claims all 300 seats, direct or through our server', async () => {
		const claimAll = () =>
			Promise.all(Array.from({ length: 300 }, () => couponTryRefused(TEAM_CODE)))
		expect(await claimAll()).toEqual(Array(300).fill(false))

		state.headers = await redeemThroughOurServer(TEAM_CODE)
		expect(await claimAll()).toEqual(Array(300).fill(false))
		expect(await store.held(OFFICE)).toBe(0)
		expect(state.warn).not.toHaveBeenCalled()
		// Let through because the code exists, not because a check failed.
		expect(state.error).not.toHaveBeenCalled()
	})

	it('is not locked out by one bad link, however often it loads', async () => {
		for (let i = 0; i < 40; i++)
			expect(await couponTryRefused('coupon_mistyped')).toBe(false)
		await Promise.all(
			Array.from({ length: 40 }, () => couponTryRefused('coupon_mistyped')),
		)
		expect(await store.held(OFFICE)).toBe(1)
		expect(await couponTryRefused(TEAM_CODE)).toBe(false)
	})

	it('can use any number of different real codes', async () => {
		state.rows = new Set(Array.from({ length: 50 }, (_, i) => `REAL${i}`))
		for (const code of state.rows)
			expect(await couponTryRefused(code)).toBe(false)
		expect(await store.held(OFFICE)).toBe(0)
	})
})

describe('after 20 unknown codes', () => {
	it('refuses short codes and warns once, without a code', async () => {
		expect(await tryUnknown(20)).toEqual(Array(20).fill(false))
		expect(await tryUnknown(5, 'more')).toEqual(Array(5).fill(true))
		const { reads } = state
		expect(await couponTryRefused(TEAM_CODE)).toBe(true)
		expect(state.reads).toBe(reads)
		expect(state.warn.mock.calls).toEqual([
			[
				'coupon.unknown_code_limit_reached',
				{ unknownCodes: 20, windowMinutes: 10 },
			],
		])

		state.headers = visitor(OTHER)
		expect(await couponTryRefused(TEAM_CODE)).toBe(false)
	})

	// The script sets these limits, so only a real Redis can show them.
	it.runIf(process.env.AIH_COUPON_TRIES_REDIS_URL)(
		'forgets the visitor and the warning after 10 minutes',
		async () => {
			await tryUnknown(21)
			expect(state.warn).toHaveBeenCalledOnce()
			for (const key of [OFFICE, `warned:${OFFICE}`]) {
				const left = await store.expiresIn(key)
				expect(left).toBeGreaterThan(9 * 60 * 1000)
				expect(left).toBeLessThanOrEqual(10 * 60 * 1000)
			}
		},
	)

	it('answers only 20 of 90 sent together in one request', async () => {
		const answers = await Promise.all(
			Array.from({ length: 90 }, (_, i) => couponTryRefused(`bulk-${i}`)),
		)
		expect(answers.filter((refused) => !refused)).toHaveLength(20)
		expect(state.reads).toBe(20)
		expect(state.warn).toHaveBeenCalledOnce()
	})

	it('lets the visitor try again 10 minutes later, and not before', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const start = Date.now()
		await tryUnknown(20)
		vi.setSystemTime(start + 10 * 60 * 1000 - 1000)
		expect(await couponTryRefused(TEAM_CODE)).toBe(true)
		vi.setSystemTime(start + 10 * 60 * 1000 + 1000)
		expect(await couponTryRefused(TEAM_CODE)).toBe(false)
	})

	it.each([
		['new', newCouponId()],
		[
			'support-made',
			deriveCouponIds({
				secret: 's',
				actorId: 'a',
				idempotencyKey: 'k',
				quantity: 1,
			})[0]!,
		],
		['private free', newSelector()],
		['stored private free', selectorDigest(newSelector())!],
		['evergreen', semanticCouponId('intent')],
		['team seat', crypto.randomUUID()],
		['early team seat', `early_${crypto.randomUUID()}`],
		['company', 'team_7k2m9qx4vb1n8d'],
		['company with a short prefix', 'abc_qwmzkxvbnrtyhp'],
		['private claim marker', BROWSER_COMP_CLAIM],
	])('still lets a %s code through, and never counts one', async (_kind, code) => {
		await couponTryRefused(code)
		expect(await store.held(OFFICE)).toBe(0)
		await tryUnknown(20)
		expect(await couponTryRefused('short')).toBe(true)
		expect(await couponTryRefused(code)).toBe(false)
	})
})

it.each([
	'SAVE20',
	'coupon_ab12c',
	`coupon_${'a'.repeat(15)}`,
	`coupon_${'a'.repeat(17)}`,
	'team_7k2m9qx4vb1n8',
	'team_7k2m9qx4vb1n8d5',
	'team_7K2M9QX4VB1N8D',
	'ab_7k2m9qx4vb1n8d',
	'group_7k2m9qx4vb1n8d',
	'team-7k2m9qx4vb1n8d',
	'some-sample-words-15-20260101',
	` ${newCouponId()}`,
	`${newCouponId()}\n`,
])('counts %j as short', (code) => {
	expect(isLongRandomCode(code)).toBe(false)
})

it.each([[['coupon_team']], [['a', 'b']], [{ id: 'coupon_team' }], [7], [true]])(
	'refuses %j without reading it',
	async (key) => {
		expect(await couponTryRefused(key)).toBe(true)
		expect(state.reads).toBe(0)
	},
)

it.each([undefined, null, ''])('has nothing to check for %j', async (key) => {
	expect(await couponTryRefused(key)).toBe(false)
	expect(state.reads).toBe(0)
})

describe('whose address counts', () => {
	it('counts an IPv6 /64 as one visitor', async () => {
		const at = async (address: string) => {
			state.headers = visitor(address)
			return couponTryRefused(TEAM_CODE)
		}
		for (let i = 0; i < 20; i++) {
			state.headers = visitor(`2001:db8:1:2:${i + 1}::${i + 1}`)
			await couponTryRefused(`nope-${i}`)
		}
		expect(await store.held('2001:db8:1:2')).toBe(20)
		expect(await at('2001:db8:1:2::1')).toBe(true)
		expect(await at('2001:0db8:0001:0002:ffff:ffff:ffff:ffff')).toBe(true)
		expect(await at('2001:db8:1:3::1')).toBe(false)
		expect(await at('2001:db8::1:2:0:1')).toBe(false)
	})

	it('keeps IPv4 visitors apart when written as IPv6', async () => {
		state.headers = visitor(`::ffff:${OFFICE}`)
		await tryUnknown(20)
		expect(await couponTryRefused(TEAM_CODE)).toBe(true)
		state.headers = visitor(`::ffff:${OTHER}`)
		expect(await couponTryRefused(TEAM_CODE)).toBe(false)
	})

	it('counts the visitor, not our server, for a relayed redemption', async () => {
		const relayed = await redeemThroughOurServer('nope')
		expect(redeemVisitor(relayed)).toBe(OFFICE)
		state.headers = relayed
		await tryUnknown(20)
		expect(await store.held(OFFICE)).toBe(20)
		expect(await store.held(SERVER)).toBe(0)

		state.headers = visitor(OTHER)
		state.headers = await redeemThroughOurServer(TEAM_CODE)
		expect(await couponTryRefused(TEAM_CODE)).toBe(false)
	})

	it('counts nobody when our server had no address to pass on', async () => {
		state.headers = new Headers()
		state.headers = await redeemThroughOurServer('nope')
		expect(redeemVisitor(state.headers)).toBe('')
		expect(await tryUnknown(30)).toEqual(Array(30).fill(false))
		expect(await store.held(SERVER)).toBe(0)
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
		await couponTryRefused('nope')
		expect(await store.held(SERVER)).toBe(1)
		expect(await store.held(OTHER)).toBe(0)
	})

	it('ignores a stale visitor header', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const relayed = await redeemThroughOurServer('nope')
		vi.setSystemTime(Date.now() + 6 * 60 * 1000)
		expect(redeemVisitor(relayed)).toBeNull()
	})

	it('counts nobody outside a request or without a real address', async () => {
		for (const from of [undefined, new Headers()]) {
			state.headers = from
			expect(await tryUnknown(30)).toEqual(Array(30).fill(false))
		}
		expect(state.reads).toBe(0)
	})
})

describe('when something is down', () => {
	it.each(['down', 'slow'] as const)(
		'lets the visitor through when Redis is %s',
		async (redis) => {
			await tryUnknown(20)
			state.redis = redis
			const started = Date.now()
			expect(await couponTryRefused(TEAM_CODE)).toBe(false)
			expect(Date.now() - started).toBeLessThan(1500)
			expect(state.error.mock.calls).toEqual([
				[
					'coupon.unknown_code_limit_failed',
					{ reason: redis === 'slow' ? 'timeout' : 'unavailable' },
				],
			])
		},
	)

	it('lets the visitor through, uncounted, when the database is down', async () => {
		state.db = 'down'
		expect(await couponTryRefused(TEAM_CODE)).toBe(false)
		expect(await store.held(OFFICE)).toBe(0)
		expect(state.error).toHaveBeenCalledOnce()
	})
})

it('makes coupon ids with 16 random characters', () => {
	const ids = Array.from({ length: 1000 }, newCouponId)
	for (const id of ids) expect(id).toMatch(/^coupon_[0-9a-z]{16}$/)
	expect(new Set(ids).size).toBe(1000)
})
