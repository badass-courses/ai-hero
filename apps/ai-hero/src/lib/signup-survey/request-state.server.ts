import { redis } from '@/server/redis-client'

import { SIGNUP_SURVEY_TTL_SECONDS } from './token'

const MAX_REQUESTS_PER_GRANT = 40

export const signupSurveyIdentityKey = (sessionId: string) =>
	`signup-survey:identity:${sessionId}`

export function readSignupSurveyIdentity(sessionId: string) {
	return redis.get<string>(signupSurveyIdentityKey(sessionId))
}

export async function admitSignupSurveyRequest(sessionId: string) {
	// Atomic increment and expiration. Shared across app instances.
	const count = await redis.eval(
		`local count = redis.call('INCR', KEYS[1])
		if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
		return count`,
		[`signup-survey:requests:${sessionId}`],
		[SIGNUP_SURVEY_TTL_SECONDS],
	)
	return typeof count === 'number' && count <= MAX_REQUESTS_PER_GRANT
}

export async function claimSignupSurveyTelemetry(
	sessionId: string,
	event: 'dismissed' | `shown:${number}` | `skipped:${number}`,
) {
	return (
		(await redis.set(`signup-survey:telemetry:${sessionId}:${event}`, 1, {
			nx: true,
			ex: SIGNUP_SURVEY_TTL_SECONDS,
		})) === 'OK'
	)
}
