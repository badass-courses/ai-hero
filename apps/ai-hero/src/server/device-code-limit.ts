import { isIP } from 'node:net'
import { requestIp } from '@/lib/learner-agent/rate-limit'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'
import { Ratelimit } from '@upstash/ratelimit'

const network = new Ratelimit({
	redis,
	prefix: 'oauth:device-code:network',
	limiter: Ratelimit.slidingWindow(10, '1 m'),
	timeout: 1000,
})

/**
 * Seconds to wait before this network may start another device sign-in, or
 * null when it may go ahead. A Redis outage lets the request through.
 */
export async function deviceCodeRetryAfter(
	request: Request,
): Promise<number | null> {
	const ip = requestIp(request)
	try {
		const verdict = await network.limit(isIP(ip) ? ip : 'unknown')
		// Upstash resolves timeouts as successful requests.
		if (verdict.reason === 'timeout') {
			void log.error('oauth.device_code_limit_failed', { reason: 'timeout' })
			return null
		}
		if (verdict.success) return null
		void log.warn('oauth.device_code_limited', { limit: 'network' })
		return Math.max(1, Math.ceil((verdict.reset - Date.now()) / 1000))
	} catch {
		void log.error('oauth.device_code_limit_failed', { reason: 'redis' })
		return null
	}
}
