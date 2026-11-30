import { randomUUID } from 'node:crypto'
import { redis } from '@/server/redis-client'

import { SIGNUP_SURVEY_STEP_LEASE_SECONDS } from './contract'

import {
	SIGNUP_SURVEY_OWNERSHIP_SECONDS,
	SIGNUP_SURVEY_TTL_SECONDS,
} from './token'

const MAX_REQUESTS_PER_GRANT = 40

export const signupSurveyKitEvidenceKey = (sessionId: string) =>
	`signup-survey:kit-evidence:${sessionId}`

export const signupSurveyIdentityKey = (sessionId: string) =>
	`signup-survey:identity:${sessionId}`

async function readContactId(key: string) {
	// Prefix on the Redis side, before the SDK can coerce a digit-only ID.
	const value = await redis.eval(
		`local id = redis.call('GET', KEYS[1])
		return id and ('contact:' .. id) or nil`,
		[key],
		[],
	)
	return typeof value === 'string' && value.startsWith('contact:')
		? value.slice('contact:'.length)
		: null
}

export function readSignupSurveyIdentity(sessionId: string) {
	return readContactId(signupSurveyIdentityKey(sessionId))
}

const ownershipKey = (sessionId: string) =>
	`signup-survey:ownership:${sessionId}`

export function readSignupSurveyOwnership(sessionId: string) {
	return readContactId(ownershipKey(sessionId))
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

const stepKey = (sessionId: string, step: number) =>
	`signup-survey:step:${sessionId}:${step}`

// Reserve before SQL. Only the reserving attempt can commit or release the
// reservation. A competing request must not report success while SQL is pending.
export async function admitSignupSurveyStepOutcome(
	sessionId: string,
	step: number,
	action: 'answered' | 'skipped',
) {
	const claim = `pending:${randomUUID()}`
	const outcome = await redis.eval(
		`local winner = redis.call('GET', KEYS[1])
		if winner then
			if string.sub(winner, 1, 8) == 'pending:' then return 2 end
			return winner == ARGV[1] and 3 or 0
		end
		redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
		return 1`,
		[stepKey(sessionId, step)],
		[
			action,
			action === 'answered' ? claim : action,
			action === 'answered'
				? SIGNUP_SURVEY_STEP_LEASE_SECONDS
				: SIGNUP_SURVEY_TTL_SECONDS,
		],
	)
	if (outcome === 2) return { status: 'busy' } as const
	if (outcome === 0) return { status: 'ignored' } as const
	if (outcome === 1 || outcome === 3)
		return {
			status: 'admitted',
			claim: outcome === 1 && action === 'answered' ? claim : undefined,
		} as const
	throw new Error('Unknown signup survey step admission')
}

export async function settleSignupSurveyAnswer(
	sessionId: string,
	step: number,
	claim: string,
	saved: boolean,
) {
	await redis.eval(
		`if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
		if ARGV[2] == 'save' then
			return redis.call('SET', KEYS[1], 'answered', 'EX', ARGV[3])
		end
		return redis.call('DEL', KEYS[1])`,
		[stepKey(sessionId, step)],
		[claim, saved ? 'save' : 'release', SIGNUP_SURVEY_TTL_SECONDS],
	)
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
