import { isIP } from 'node:net'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'
import { Ratelimit } from '@upstash/ratelimit'

const network = new Ratelimit({
	redis,
	prefix: 'auth:signin:network',
	limiter: Ratelimit.slidingWindow(10, '10 m'),
	timeout: 1000,
})
const email = new Ratelimit({
	redis,
	prefix: 'auth:signin:email',
	limiter: Ratelimit.slidingWindow(6, '1 h'),
	timeout: 1000,
})

/** Check both windows concurrently so a Redis outage costs at most one timeout. */
export async function signInLimited(headers: Headers, emailHash: string) {
	const ip =
		headers.get('x-real-ip')?.trim() ||
		headers.get('x-forwarded-for')?.split(',')[0]?.trim()
	try {
		const [source, recipient] = await Promise.all([
			ip && isIP(ip) ? network.limit(ip) : undefined,
			email.limit(emailHash),
		])
		// Upstash resolves timeouts as successful requests.
		if (source?.reason === 'timeout' || recipient.reason === 'timeout') {
			void log.error('auth.signin_limit_failed', { reason: 'timeout' })
			return false
		}
		if (source?.success === false || !recipient.success) {
			void log.warn('auth.signin_limited', {
				limit: source?.success === false ? 'network' : 'email',
				email_hash: emailHash,
			})
			return true
		}
	} catch {
		void log.error('auth.signin_limit_failed', { reason: 'redis' })
	}
	return false
}
