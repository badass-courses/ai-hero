import { redis } from '@/server/redis-client'

import {
	SIGNUP_SURVEY_OWNERSHIP_SECONDS,
	SIGNUP_SURVEY_TTL_SECONDS,
} from './token'

const MAX_REQUESTS_PER_GRANT = 40

export const signupSurveyKitEvidenceKey = (sessionId: string) =>
	`signup-survey:kit-evidence:${sessionId}`

export const signupSurveyIdentityKey = (sessionId: string) =>
	`signup-survey:identity:${sessionId}`

export function readSignupSurveyIdentity(sessionId: string) {
	return redis.get<string>(signupSurveyIdentityKey(sessionId))
}

const ownershipKey = (sessionId: string) =>
	`signup-survey:ownership:${sessionId}`

export function readSignupSurveyOwnership(sessionId: string) {
	return redis.get<string>(ownershipKey(sessionId))
}

export function markSignupSurveyOwnership(
	sessionId: string,
	contactId: string,
) {
	return redis.set(ownershipKey(sessionId), contactId, {
		nx: true,
		ex: SIGNUP_SURVEY_OWNERSHIP_SECONDS,
	})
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
	event:
		| 'dismissed'
		| 'identity-unresolved'
		| 'evidence-pending'
		| `shown:${number}`
		| `skipped:${number}`,
) {
	return (
		(await redis.set(`signup-survey:telemetry:${sessionId}:${event}`, 1, {
			nx: true,
			ex: SIGNUP_SURVEY_TTL_SECONDS,
		})) === 'OK'
	)
}
