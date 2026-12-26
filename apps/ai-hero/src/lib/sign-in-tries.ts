import 'server-only'

import { createHash, randomUUID } from 'node:crypto'
import {
	failureReason,
	requestNetwork,
	TRIES,
	TRIES_WINDOW_MS,
	withinBudget,
} from '@/lib/visitor-tries'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'

const PREFIX = 'auth:refused-sign-ins'

// 1 while there are tries left, 0 when there are none, -1 for none left and
// nobody warned yet.
const TRIES_LEFT = `
local now, window, tries = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) < tries then return 1 end
if redis.call('SET', KEYS[2], 1, 'NX', 'PX', window) then return -1 end
return 0
`

// A second click on a link that has just signed somebody in is refused, and it
// can be answered before the first. So neither order counts it: an accepted link
// takes back its refusals, and is not counted afterwards.
const REFUSED = `
if redis.call('ZSCORE', KEYS[2], ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], tonumber(ARGV[1]), ARGV[3] .. ':' .. ARGV[4])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]))
return 1
`
const ACCEPTED = `
local now, window, link = tonumber(ARGV[1]), tonumber(ARGV[2]), ARGV[3]
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now - window)
redis.call('ZADD', KEYS[2], now, link)
redis.call('PEXPIRE', KEYS[2], window)
for _, try in ipairs(redis.call('ZRANGE', KEYS[1], 0, -1)) do
	if string.sub(try, 1, string.len(link)) == link then
		redis.call('ZREM', KEYS[1], try)
	end
end
return 1
`

export type SignInTries = {
	/** False once this network has been refused too often: don't try the link. */
	left(): Promise<boolean>
	refused(link: string): Promise<void>
	accepted(link: string): Promise<void>
}

/**
 * Refused sign-in links per network. Count a link only after it was answered, so
 * any number of people can sign in from one address at the same moment. Any
 * failure lets the visitor through: a sign-in never depends on this.
 */
export function signInTries(request: Request): SignInTries {
	const from = requestNetwork(request)
	const refusedKey = `${PREFIX}:${from}`
	const warnedKey = `${PREFIX}:warned:${from}`
	const acceptedKey = `${PREFIX}:accepted:${from}`
	// Once Redis has failed this request, don't make the visitor wait for it again.
	let working = from !== null

	const run = async (
		script: string,
		keys: string[],
		args: (string | number)[],
	) => {
		if (!working) return 1
		try {
			return await withinBudget(
				redis.eval<(string | number)[], number>(script, keys, [
					Date.now(),
					TRIES_WINDOW_MS,
					...args,
				]),
			)
		} catch (error) {
			working = false
			void log.error('auth.refused_sign_in_limit_failed', {
				reason: failureReason(error),
			})
			return 1
		}
	}
	const digest = (link: string) =>
		createHash('sha256').update(link).digest('hex')

	return {
		async left() {
			const left = await run(TRIES_LEFT, [refusedKey, warnedKey], [TRIES])
			if (left < 0)
				void log.warn('auth.refused_sign_in_limit_reached', {
					refusedTries: TRIES,
					windowMinutes: TRIES_WINDOW_MS / 60_000,
				})
			return left > 0
		},
		async refused(link) {
			await run(
				REFUSED,
				[refusedKey, acceptedKey],
				[digest(link), randomUUID()],
			)
		},
		async accepted(link) {
			await run(ACCEPTED, [refusedKey, acceptedKey], [digest(link)])
		},
	}
}
