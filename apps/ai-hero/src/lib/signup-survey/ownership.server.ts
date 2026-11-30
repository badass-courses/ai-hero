import { env } from '@/env.mjs'
import { DROVR_AUTHORITY_TENANT_ID } from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import { z } from 'zod'

import { attachSignupSurveyContact } from './answers.server'
import { SIGNUP_SURVEY_COOKIE } from './contract'
import { signupSurveyEnabled } from './enabled.server'
import { markSignupSurveyOwnership } from './request-state.server'
import { readConfirmationCookie } from './token'

const acceptedClaims = z.object({
	p: z.literal('confirm'),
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
	const candidates = cookies.filter(({ name }) =>
		name.startsWith(`${SIGNUP_SURVEY_COOKIE}_`),
	)
	if (!candidates.length) return
	let decoded: unknown
	try {
		decoded = JSON.parse(
			Buffer.from(acceptedToken.split('.')[1] ?? '', 'base64url').toString(
				'utf8',
			),
		)
	} catch {
		return
	}
	const claims = acceptedClaims.safeParse(decoded)
	if (!claims.success || !(await signupSurveyEnabled())) return
	for (const { name, value } of candidates) {
		const grant = readConfirmationCookie(env.NEXTAUTH_SECRET, name, value)
		if (grant?.contactId !== claims.data.c || grant.formId !== claims.data.f)
			continue
		await markSignupSurveyOwnership(grant.sessionId, grant.contactId)
		await attachSignupSurveyContact(grant.sessionId, grant.contactId)
	}
}
