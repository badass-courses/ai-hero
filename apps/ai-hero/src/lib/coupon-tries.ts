import 'server-only'

import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { headers } from 'next/headers'
import { unstable_rethrow } from 'next/navigation'
import { coupon } from '@/db/schema'
import { selectorDigest } from '@/lib/coupon-batches/selector'
import { requestIp } from '@/lib/learner-agent/rate-limit'
import { redeemVisitor } from '@/lib/redeem-visitor'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'
import { Ratelimit } from '@upstash/ratelimit'
import { eq, or } from 'drizzle-orm'

const UNKNOWN_CODES = 20
const WINDOW_MINUTES = 10
const REDIS_BUDGET_MS = 500
const PREFIX = 'coupon:unknown-codes'

const unknownCodes = new Ratelimit({
	redis,
	prefix: PREFIX,
	limiter: Ratelimit.slidingWindow(UNKNOWN_CODES, `${WINDOW_MINUTES} m`),
})
const once = { nx: true, ex: WINDOW_MINUTES * 60 } as const

/** The visitor's address, or null when there is nobody we can fairly count. */
async function visitorAddress() {
	let from: Headers
	try {
		from = await headers()
	} catch (error) {
		unstable_rethrow(error)
		return null // a job or script, not a request
	}
	const address = redeemVisitor(from) ?? requestIp({ headers: from })
	return isIP(address) ? address : null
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
		.where(or(eq(coupon.id, key), eq(coupon.code, selectorDigest(key) ?? key)))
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

async function countUnknownCode(address: string, key: string) {
	// Reloading one bad link, or a whole team opening it, is one unknown code.
	const digest = createHash('sha256').update(key).digest('hex')
	if (!(await redis.set(`${PREFIX}:seen:${address}:${digest}`, 1, once))) return
	const { success, remaining } = await unknownCodes.limit(address)
	if (success && remaining > 0) return
	if (!(await redis.set(`${PREFIX}:warned:${address}`, 1, once))) return
	void log.warn('coupon.unknown_code_limit_reached', {
		unknownCodes: UNKNOWN_CODES,
		windowMinutes: WINDOW_MINUTES,
	})
}

/**
 * Call with every coupon id or code a visitor supplies, before reading it. True
 * means this address has tried too many codes that don't exist, and the caller
 * must answer as it would for an unknown code.
 *
 * Only distinct codes with no row count. Codes that exist never do, so a team
 * claiming hundreds of seats from one address is not slowed. Any failure here
 * lets the visitor through.
 */
export async function couponTryRefused(key: unknown): Promise<boolean> {
	if (typeof key !== 'string' || !key) return false
	const address = await visitorAddress()
	if (!address) return false
	try {
		const [remaining, exists] = await Promise.all([
			withinBudget(unknownCodes.getRemaining(address)),
			couponExists(key),
		])
		if (remaining <= 0) return true
		if (!exists) await withinBudget(countUnknownCode(address, key))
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
