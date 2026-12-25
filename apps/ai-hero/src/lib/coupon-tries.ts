import 'server-only'

import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { headers } from 'next/headers'
import { unstable_rethrow } from 'next/navigation'
import { coupon } from '@/db/schema'
import { isLongRandomCode } from '@/lib/coupon-id'
import { requestIp } from '@/lib/learner-agent/rate-limit'
import { redeemVisitor } from '@/lib/redeem-visitor'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'
import { eq, or } from 'drizzle-orm'

const UNKNOWN_CODES = 20
const WINDOW_MS = 10 * 60 * 1000
const REDIS_BUDGET_MS = 500
const PREFIX = 'coupon:unknown-codes'

// Take a place for a code, in one step, so codes sent together can't share the
// last one. A code that already holds a place takes no other. The answer is 1
// for a place, 0 for none left, -1 for none left and nobody warned yet.
// @upstash/ratelimit can count but can't give a place back.
const TAKE_PLACE = `
local now, window, places, code = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZSCORE', KEYS[1], code) then return 1 end
if redis.call('ZCARD', KEYS[1]) >= places then
	if redis.call('SET', KEYS[2], 1, 'NX', 'PX', window) then return -1 end
	return 0
end
redis.call('ZADD', KEYS[1], now, code)
redis.call('PEXPIRE', KEYS[1], window)
return 1
`

/** One person can hold a whole IPv6 /64, so count that as one address. */
function network(address: string) {
	if (isIP(address) !== 6) return address
	const full = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1)
	if (full.startsWith('::ffff:')) return full // an IPv4 address in IPv6 form
	const [head = '', tail] = full.split('::')
	const groups = head.split(':').filter(Boolean)
	if (tail !== undefined) {
		const last = tail.split(':').filter(Boolean)
		while (groups.length + last.length < 8) groups.push('0')
		groups.push(...last)
	}
	return groups.slice(0, 4).join(':')
}

/** The visitor's network, or null when there is nobody we can fairly count. */
async function visitorNetwork() {
	let from: Headers
	try {
		from = await headers()
	} catch (error) {
		unstable_rethrow(error)
		return null // a job or script, not a request
	}
	const address = redeemVisitor(from) ?? requestIp({ headers: from })
	return isIP(address) ? network(address) : null
}

// The client reads DATABASE_URL as it loads, so load it on first use, once.
let client: Promise<typeof import('@/db/client')> | undefined
const loadClient = () => (client ??= import('@/db/client'))

/** Whether any row answers to this key, including expired and used-up ones. */
async function couponExists(key: string) {
	const { db } = await loadClient()
	const [row] = await db
		.select({ id: coupon.id })
		.from(coupon)
		.where(or(eq(coupon.id, key), eq(coupon.code, key)))
		.limit(1)
	return row !== undefined
}

async function withinBudget<T>(work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error('timeout')), REDIS_BUDGET_MS)
			}),
		])
	} finally {
		clearTimeout(timer)
	}
}

/**
 * Call with every coupon id or code a visitor supplies, before reading it. True
 * means the caller must answer as it would for an unknown code: either this
 * isn't text, or this visitor's network has tried too many codes that don't
 * exist.
 *
 * Each code takes a place before it is read and gives it back if it exists, so
 * a team claiming hundreds of seats from one address is not slowed. Long random
 * codes are never counted or refused. Any failure lets the visitor through.
 */
export async function couponTryRefused(key: unknown): Promise<boolean> {
	if (key === undefined || key === null || key === '') return false
	// Only text can be a code.
	if (typeof key !== 'string') return true
	if (isLongRandomCode(key)) return false
	const visitor = await visitorNetwork()
	if (!visitor) return false
	const places = `${PREFIX}:${visitor}`
	const code = createHash('sha256').update(key).digest('hex')
	try {
		const place = await withinBudget(
			redis.eval<(string | number)[], number>(
				TAKE_PLACE,
				[places, `${PREFIX}:warned:${visitor}`],
				[Date.now(), WINDOW_MS, UNKNOWN_CODES, code],
			),
		)
		if (place < 1) {
			if (place < 0)
				void log.warn('coupon.unknown_code_limit_reached', {
					unknownCodes: UNKNOWN_CODES,
					windowMinutes: WINDOW_MS / 60_000,
				})
			return true
		}
		let keep = false
		try {
			keep = !(await couponExists(key))
		} finally {
			if (!keep) await withinBudget(redis.zrem(places, code))
		}
	} catch (error) {
		void log.error('coupon.unknown_code_limit_failed', {
			reason:
				error instanceof Error && error.message === 'timeout'
					? 'timeout'
					: 'unavailable',
		})
	}
	return false
}
