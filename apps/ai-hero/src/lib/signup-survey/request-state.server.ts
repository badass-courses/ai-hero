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

// The first actionable request wins the step, independently of browser aborts.
// Let the same answer action retry an ambiguous SQL write; MySQL owns its payload.
export async function admitSignupSurveyStepOutcome(
	sessionId: string,
	step: number,
	action: 'answered' | 'skipped',
) {
	const outcome = await redis.eval(
		`local winner = redis.call('GET', KEYS[1])
		if winner then return winner == ARGV[1] and 1 or 0 end
		redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
		return 1`,
		[`signup-survey:step:${sessionId}:${step}`],
		[action, SIGNUP_SURVEY_TTL_SECONDS],
	)
	return outcome === 1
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
