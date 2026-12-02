import { Ratelimit } from '@upstash/ratelimit'
import type { Redis } from '@upstash/redis'

export function teamIpLimits(redis: Redis) {
	const limit = (ip: string, prefix: string, budget: number) =>
		new Ratelimit({
			redis,
			prefix,
			limiter: Ratelimit.slidingWindow(budget, '24 h'),
		})
			.limit(ip)
			.then((result) => result.success)
	return {
		invoice: (ip: string) => limit(ip, 'team_invoice_ip', 5),
		quote: (ip: string) => limit(ip, 'team_quote_ip', 30),
	}
}
