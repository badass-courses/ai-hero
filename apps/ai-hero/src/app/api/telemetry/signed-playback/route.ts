import type { NextRequest } from 'next/server'
import { env } from '@/env.mjs'
import { buyPathOrigin, normalizeBuyPathOrigin } from '@/lib/buy-path/origin'
import { signedPlaybackEventSchema } from '@/lib/signed-playback-events'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'
import { Ratelimit } from '@upstash/ratelimit'

const MAX_BYTES = 512

const limiter = new Ratelimit({
	redis,
	prefix: 'signed-playback-ingest',
	limiter: Ratelimit.slidingWindow(60, '1 m'),
})

/**
 * Counts what only the browser sees: a signed video that errored, or one that
 * went to its public id. No session or database read, so it still answers when
 * those are what broke the renewal.
 */
export async function POST(request: NextRequest) {
	const reply = (status: number) => new Response(null, { status })
	const origin = buyPathOrigin({
		publicUrl: env.NEXT_PUBLIC_URL,
		vercelEnvironment: process.env.VERCEL_ENV,
		vercelDeploymentHost: process.env.VERCEL_URL,
	})
	if (
		!origin ||
		normalizeBuyPathOrigin(request.headers.get('origin')) !== origin
	)
		return reply(403)

	const ip =
		request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
	// Without the limiter, count anyway. Losing these during an outage hides
	// the outage; the worst case here is extra log lines.
	const allowed = await limiter.limit(ip).then(
		({ success }) => success,
		() => true,
	)
	if (!allowed) return reply(429)

	if (Number(request.headers.get('content-length')) > MAX_BYTES)
		return reply(413)
	const body = await request.text()
	if (body.length > MAX_BYTES) return reply(413)
	let input: unknown
	try {
		input = JSON.parse(body)
	} catch {
		return reply(400)
	}
	const parsed = signedPlaybackEventSchema.safeParse(input)
	if (!parsed.success) return reply(400)

	const { event, ...data } = parsed.data
	await log.info(`video.signed_playback.${event}`, {
		...data,
		source: 'player',
	})
	return reply(204)
}
