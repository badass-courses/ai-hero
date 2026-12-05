import { timingSafeEqual } from 'node:crypto'
import { db } from '@/db'
import { env } from '@/env.mjs'
import {
	CouponAttemptRequest,
	lookupCouponAttempt,
} from '@/lib/subscriber-marketing/drovr-coupon-attempt-lookup'

const json = (body: unknown, status: number) =>
	Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

// Same check as /api/drovr/intents. Keep that route unchanged.
const bearerMatches = (header: string | null, secret: string): boolean => {
	const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : ''
	if (!token) return false
	const a = Buffer.from(token)
	const b = Buffer.from(secret)
	return a.length === b.length && timingSafeEqual(a, b)
}

export async function POST(request: Request) {
	const secret = env.DROVR_EXECUTOR_TOKEN
	if (!secret) return json({ reason: 'executor-not-configured' }, 503)
	if (!bearerMatches(request.headers.get('authorization'), secret)) {
		return json({ reason: 'unauthorized' }, 401)
	}

	let body: unknown
	try {
		body = await request.json()
	} catch {
		return json({ reason: 'malformed-request' }, 400)
	}
	const parsed = CouponAttemptRequest.safeParse(body)
	if (!parsed.success) return json({ reason: 'invalid-request' }, 400)

	const result = await lookupCouponAttempt(parsed.data, db)
	return json(result.body, result.status)
}
