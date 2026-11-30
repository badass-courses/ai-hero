import { NextRequest } from 'next/server'
import { env } from '@/env.mjs'
import { saveSignupSurveyAnswer } from '@/lib/signup-survey/answers.server'
import {
	SIGNUP_SURVEY_HEADER,
	signupSurveyEvent,
} from '@/lib/signup-survey/contract'
import { signupSurveyEnabled } from '@/lib/signup-survey/enabled.server'
import {
	admitSignupSurveyRequest,
	claimSignupSurveyTelemetry,
	readSignupSurveyIdentity,
} from '@/lib/signup-survey/request-state.server'
import { readSignupSurveyToken } from '@/lib/signup-survey/token'
import { log } from '@/server/logger'

// Advisory to the form, not authorization. Neither path waits for this GET
// before submitting. Issuance and writes recheck the flag independently.
export async function GET() {
	return new Response(null, {
		status: env.NEXTAUTH_SECRET && (await signupSurveyEnabled()) ? 204 : 404,
		headers: { 'Cache-Control': 'public, max-age=15, s-maxage=15' },
	})
}

export async function POST(req: NextRequest) {
	const grant = readSignupSurveyToken({
		secret: env.NEXTAUTH_SECRET,
		token: req.headers.get(SIGNUP_SURVEY_HEADER),
		proof: (cookieName) => req.cookies.get(cookieName)?.value,
	})
	if (!grant) return new Response(null, { status: 401 })
	let context: { contactId: string; step: number } | undefined
	try {
		if (!(await admitSignupSurveyRequest(grant.sessionId)))
			return new Response(null, { status: 429 })
		if (!(await signupSurveyEnabled()))
			return new Response(null, { status: 404 })

		// The request can describe a step but never choose a contact or an email.
		const payload: unknown = await req.json().catch(() => null)
		const parsed = signupSurveyEvent.safeParse(payload)
		if (!parsed.success) return new Response(null, { status: 400 })
		const event = parsed.data
		const contactId =
			grant.source === 'drovr'
				? grant.contactId
				: await readSignupSurveyIdentity(grant.sessionId)
		if (!contactId) return new Response(null, { status: 425 })
		context = { contactId, step: event.step }
		if (event.action === 'answered') {
			const result = await saveSignupSurveyAnswer(grant, contactId, event)
			if (result === 'missing-contact')
				return new Response(null, { status: 401 })
			if (result === 'duplicate') return new Response(null, { status: 204 })
		} else {
			const key =
				event.action === 'dismissed'
					? event.action
					: (`${event.action}:${event.step}` as const)
			if (!(await claimSignupSurveyTelemetry(grant.sessionId, key)))
				return new Response(null, { status: 204 })
		}
		await log
			.info(
				event.action === 'dismissed'
					? 'signup-survey.dismissed'
					: `signup-survey.step.${event.action}`,
				context,
			)
			.catch(() => undefined)
		return new Response(null, { status: 204 })
	} catch {
		await log
			.warn('signup-survey.save.failed', context ?? {})
			.catch(() => undefined)
		return new Response(null, { status: 503 })
	}
}
