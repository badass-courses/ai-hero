import { after, NextResponse } from 'next/server'
import { env } from '@/env.mjs'
import { emailEquivalenceKey } from '@/lib/subscriber-marketing/contact-email-equivalence'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'

import { SIGNUP_SURVEY_HEADER, SIGNUP_SURVEY_PATH } from './contract'
import { signupSurveyEnabled } from './enabled.server'
import { signupSurveyKitEvidenceKey } from './request-state.server'
import {
	confirmationCookieValue,
	issueSignupSurveyToken,
	SIGNUP_SURVEY_OWNERSHIP_SECONDS,
	SIGNUP_SURVEY_TTL_SECONDS,
	type SignupSurveyContact,
} from './token'

export type KitSubscriber = {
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
	if (!secret) return
	try {
		if (!(await signupSurveyEnabled())) return
		const identity = grantContact()
		if (!identity) return
		const { token, proof, cookieName, sessionId } = issueSignupSurveyToken(
			identity.source === 'kit'
				? { secret, source: 'kit' }
				: { secret, ...identity },
		)
		if (identity.source === 'kit') {
			// Record the provider receipt, not a local contact. A passive reader
			// must never trigger contact creation.
			after(async () => {
				try {
					if (!(await signupSurveyEnabled())) return
					await redis.set(
						signupSurveyKitEvidenceKey(sessionId),
						identity.subscriber,
						{
							ex: SIGNUP_SURVEY_TTL_SECONDS,
						},
					)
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
			confirmationCookie:
				identity.source === 'drovr'
					? {
							name: cookieName,
							value: confirmationCookieValue(proof, token),
							path: '/confirm/submit',
							maxAge: SIGNUP_SURVEY_OWNERSHIP_SECONDS,
						}
					: undefined,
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
	// Append verbatim: cookie-map mutation can collapse same-name cookies on
	// different paths and reserialize unrelated signup cookies.
	for (const cookie of [offer.cookie, offer.confirmationCookie]) {
		if (!cookie) continue
		const { name, value, maxAge, path } = cookie
		result.headers.append(
			'Set-Cookie',
			[
				`${name}=${value}`,
				`Max-Age=${maxAge}`,
				`Path=${path}`,
				'HttpOnly',
				'SameSite=Strict',
				...(offer.cookie.secure ? ['Secure'] : []),
			].join('; '),
		)
	}
	return result
}

export async function resolveSignupSurveyKitContact(subscriber: KitSubscriber) {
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
	const repository = new DrizzleCaptureMarketingRepository(db)
	// Use the same provider identity as DOI intake. Don't merge arbitrary
	// duplicate email rows or reassign an existing Kit identity.
	if (!(await repository.findProviderIdentity('kit', externalId))) {
		const doiIdentity = await repository.findProviderIdentity(
			'ai-hero',
			`doi-email:${emailEquivalenceKey(subscriber.email_address)}`,
		)
		if (doiIdentity) {
			const existing = await repository.findContactById(doiIdentity.contactId)
			// Reuse for this grant without joining or mutating provider identities.
			return sameKitEmail(existing?.email, subscriber.email_address)
				? existing?.id
				: undefined
		}
	}
	// The helper consumes identity evidence only. No ContactEvent is emitted.
	const { contact } = await resolveOrCreateCaptureIdentity({
		repository,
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
	if (sameKitEmail(contact.email, subscriber.email_address)) return contact.id
}

function sameKitEmail(stored: string | null | undefined, accepted: string) {
	return stored?.trim().toLowerCase() === accepted.trim().toLowerCase()
}
