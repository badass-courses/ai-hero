import { NextRequest } from 'next/server'
import { env } from '@/env.mjs'
import { saveSignupSurveyAnswer } from '@/lib/signup-survey/answers.server'
import {
	SIGNUP_SURVEY_COOKIE,
	SIGNUP_SURVEY_HEADER,
	signupSurveyEvent,
} from '@/lib/signup-survey/contract'
import { signupSurveyEnabled } from '@/lib/signup-survey/enabled.server'
import { readSignupSurveyToken } from '@/lib/signup-survey/token'
import { log } from '@/server/logger'

export async function POST(req: NextRequest) {
	const grant = readSignupSurveyToken({
		secret: env.NEXTAUTH_SECRET,
		token: req.headers.get(SIGNUP_SURVEY_HEADER),
		proof: req.cookies.get(SIGNUP_SURVEY_COOKIE)?.value,
	})
	if (!grant) return new Response(null, { status: 401 })
	if (!(await signupSurveyEnabled())) return new Response(null, { status: 404 })

	// The request can describe a step but never choose a contact or an email.
	const payload: unknown = await req.json().catch(() => null)
	const parsed = signupSurveyEvent.safeParse(payload)
	if (!parsed.success) return new Response(null, { status: 400 })
	const event = parsed.data
	const context = { contactId: grant.contactId, step: event.step }
	try {
		if (event.action === 'answered') {
			const result = await saveSignupSurveyAnswer(grant, event)
			if (result === 'missing-contact')
				return new Response(null, { status: 401 })
			if (result === 'duplicate') return new Response(null, { status: 204 })
		}
		await log
			.info(`signup-survey.step.${event.action}`, context)
			.catch(() => undefined)
		return new Response(null, { status: 204 })
	} catch {
		await log.warn('signup-survey.save.failed', context).catch(() => undefined)
		return new Response(null, { status: 503 })
	}
}
