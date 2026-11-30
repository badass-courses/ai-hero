import { after, NextResponse } from 'next/server'
import { env } from '@/env.mjs'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'

import { SIGNUP_SURVEY_HEADER, SIGNUP_SURVEY_PATH } from './contract'
import { signupSurveyEnabled } from './enabled.server'
import { signupSurveyIdentityKey } from './request-state.server'
import {
	issueSignupSurveyToken,
	SIGNUP_SURVEY_TTL_SECONDS,
	type SignupSurveyContact,
} from './token'

type KitSubscriber = {
	id: string | number | undefined
	email_address: string
	first_name?: string | null
}
type OfferIdentity =
	| Extract<SignupSurveyContact, { source: 'drovr' }>
	| { source: 'kit'; subscriber: KitSubscriber }

export const signupSurveyKitIdentity = (subscriber: KitSubscriber) =>
	subscriber.id && subscriber.email_address
		? { source: 'kit' as const, subscriber }
		: undefined

export async function prepareSignupSurvey(
	grantContact: () => OfferIdentity | undefined,
) {
	const secret = env.NEXTAUTH_SECRET
	if (!secret || !(await signupSurveyEnabled())) return
	try {
		const identity = grantContact()
		if (!identity) return
		const { token, proof, cookieName, sessionId } = issueSignupSurveyToken(
			identity.source === 'kit'
				? { secret, source: 'kit' }
				: { secret, ...identity },
		)
		if (identity.source === 'kit') {
			after(async () => {
				try {
					if (!(await signupSurveyEnabled())) return
					const contactId = await resolveSignupSurveyKitContact(
						identity.subscriber,
					)
					if (contactId) {
						await redis.set(signupSurveyIdentityKey(sessionId), contactId, {
							ex: SIGNUP_SURVEY_TTL_SECONDS,
						})
					} else {
						await log
							.warn('signup-survey.offer.identity_unresolved')
							.catch(() => undefined)
					}
				} catch {
					await log.warn('signup-survey.offer.failed').catch(() => undefined)
				}
			})
		}
		return {
			token,
			cookie: {
				name: cookieName,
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
	}
}

export async function withSignupSurvey(
	req: Request,
	response: Response,
	grantContact: () => OfferIdentity | undefined,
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

async function resolveSignupSurveyKitContact(subscriber: KitSubscriber) {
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
	// The helper consumes identity evidence only. No ContactEvent is emitted.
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
		contact.email?.trim().toLowerCase() ===
		subscriber.email_address.trim().toLowerCase()
	) {
		return contact.id
	}
}
