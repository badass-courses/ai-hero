import { Redis } from '@upstash/redis'

let client: Redis | undefined

export function getConfirmationRedis() {
	return (client ??= Redis.fromEnv({
		signal: () => AbortSignal.timeout(750),
		retry: false,
	}))
}
