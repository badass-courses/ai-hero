import { env } from '@/env.mjs'
import { DROVR_AUTHORITY_TENANT_ID } from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import { enqueueGoalInterestFact } from '@/lib/subscriber-marketing/survey-interest-facts-live'
import { log } from '@/server/logger'
import { z } from 'zod'

import { attachSignupSurveyContact } from './answers.server'
import { SIGNUP_SURVEY_COOKIE } from './contract'
import { signupSurveyEnabled } from './enabled.server'
import { markSignupSurveyOwnership } from './request-state.server'
import { readConfirmationCookie } from './token'

// drovr /signups → PostShiba → apps/api/src/confirm/link.ts →
// packages/domain-signup/src/token.ts:6–15,43–55 (c1, not public intake s3).
const acceptedClaims = z.object({
	p: z.literal('confirm'),
	iat: z.number().int(),
	exp: z.number().int(),
	c: z.string().min(1),
	f: z.string().min(1),
	t: z.literal(DROVR_AUTHORITY_TENANT_ID),
})

// Call only after drovr accepts the exact token on the confirm POST. Drovr,
// not this parser, verifies the token's MAC and authorizes confirmation.
export async function bindAcceptedConfirmation(
	acceptedToken: string,
	cookies: readonly { name: string; value: string }[],
) {
	const candidates = cookies.filter(({ name }) => name === SIGNUP_SURVEY_COOKIE)
	if (!candidates.length || !(await signupSurveyEnabled())) return
	const [version, payload, signature, extra] = acceptedToken.split('.')
	let decoded: unknown
	try {
		if (
			version !== 'c1' ||
			!payload ||
			!/^[\w-]{43}$/.test(signature ?? '') ||
			extra !== undefined
		)
			throw new Error('Unknown confirmation envelope')
		decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
	} catch {
		await log
			.warn('signup-survey.confirmation.unsupported_token')
			.catch(() => undefined)
		return
	}
	const claims = acceptedClaims.safeParse(decoded)
	if (!claims.success) {
		await log
			.warn('signup-survey.confirmation.unsupported_claims')
			.catch(() => undefined)
		return
	}
	for (const { name, value } of candidates) {
		const grant = readConfirmationCookie(env.NEXTAUTH_SECRET, name, value)
		if (grant?.contactId !== claims.data.c || grant.formId !== claims.data.f)
			continue
		// A confirmation is grant-level; use Q1 as the reference step.
		const link = { step: 1 as const, placement: grant.placement }
		if (
			(await markSignupSurveyOwnership(grant.sessionId, grant.contactId)) ===
			'OK'
		)
			await log
				.info('signup-survey.link.bound', {
					...link,
					contactId: grant.contactId,
				})
				.catch(() => undefined)
		await attachSignupSurveyContact(
			grant.sessionId,
			grant.contactId,
			grant.formId,
			enqueueGoalInterestFact,
			link,
		)
	}
}
