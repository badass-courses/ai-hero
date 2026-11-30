import { NextResponse } from 'next/server'
import { env } from '@/env.mjs'
import { log } from '@/server/logger'

import {
	SIGNUP_SURVEY_COOKIE,
	SIGNUP_SURVEY_HEADER,
	SIGNUP_SURVEY_PATH,
} from './contract'
import { signupSurveyEnabled } from './enabled.server'
import {
	issueSignupSurveyToken,
	SIGNUP_SURVEY_TTL_SECONDS,
	type SignupSurveyGrant,
} from './token'

type SignupSurveyContact = {
	contactId: string
	source: SignupSurveyGrant['source']
}

export async function prepareSignupSurvey(
	grantContact: () => Promise<SignupSurveyContact | undefined>,
) {
	const secret = env.NEXTAUTH_SECRET
	if (!secret || !(await signupSurveyEnabled())) return
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		const identity = await Promise.race([
			grantContact(),
			new Promise<undefined>((resolve) => {
				timer = setTimeout(() => resolve(undefined), 350)
			}),
		])
		if (!identity?.contactId) return
		const { token, proof } = issueSignupSurveyToken({ secret, ...identity })
		return {
			token,
			cookie: {
				name: SIGNUP_SURVEY_COOKIE,
				value: proof,
				httpOnly: true,
				secure: env.NODE_ENV === 'production',
				sameSite: 'strict' as const,
				path: SIGNUP_SURVEY_PATH,
				maxAge: SIGNUP_SURVEY_TTL_SECONDS,
			},
		}
	} catch {
		void log.warn('signup-survey.offer.failed').catch(() => undefined)
	} finally {
		clearTimeout(timer)
	}
}

export async function withSignupSurvey(
	req: Request,
	response: Response,
	grantContact: () => Promise<SignupSurveyContact | undefined>,
) {
	if (req.headers.get(SIGNUP_SURVEY_HEADER) !== '1') return response
	const offer = await prepareSignupSurvey(grantContact)
	if (!offer) return response
	const result = new NextResponse(response.body, response)
	result.headers.set(SIGNUP_SURVEY_HEADER, offer.token)
	result.headers.set('Cache-Control', 'no-store')
	result.cookies.set(offer.cookie)
	return result
}

export async function resolveSignupSurveyKitContact(subscriber: {
	id: string | number | undefined
	email_address: string
	first_name?: string | null
}) {
	if (!subscriber.id) return
	const [
		{ db },
		{ DrizzleCaptureMarketingRepository },
		{ resolveOrCreateCaptureIdentity },
		{ normalizeContactEvent },
	] = await Promise.all([
		import('@/db/client'),
		import('@/lib/subscriber-marketing/drizzle-capture-repository'),
		import('@/lib/subscriber-marketing/capture-contact-event'),
		import('@/lib/subscriber-marketing/normalize-contact-event'),
	])
	const externalId = String(subscriber.id)
	const now = new Date().toISOString()
	const { contact } = await resolveOrCreateCaptureIdentity({
		repository: new DrizzleCaptureMarketingRepository(db),
		now,
		creationOptions: { suppressBirthDelivery: true },
		event: normalizeContactEvent({
			provider: 'kit',
			providerEventId: `signup-survey:${externalId}`,
			eventType: 'signup-survey.identity',
			occurredAt: now,
			email: subscriber.email_address,
			name: subscriber.first_name ?? undefined,
			externalId,
			message: 'Signup survey contact identity from a successful Kit signup.',
			privacyLevel: 'internal',
		}),
	})
	if (
		contact.email?.trim().toLowerCase() !==
		subscriber.email_address.trim().toLowerCase()
	)
		return
	return { contactId: contact.id, source: 'kit' as const }
}
