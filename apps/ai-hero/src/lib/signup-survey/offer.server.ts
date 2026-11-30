import { after, NextResponse } from 'next/server'
import { env } from '@/env.mjs'
import { emailEquivalenceKey } from '@/lib/subscriber-marketing/contact-email-equivalence'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'

import {
	SIGNUP_SURVEY_HEADER,
	SIGNUP_SURVEY_PATH,
	SIGNUP_SURVEY_PLACEMENT_HEADER,
	signupSurveyPlacement,
	type SignupSurveyPlacement,
} from './contract'
import { signupSurveyEnabled } from './enabled.server'
import { signupSurveyKitEvidenceKey } from './request-state.server'
import {
	issueSignupSurveyToken,
	SIGNUP_SURVEY_CONFIRMATION_SECONDS,
	SIGNUP_SURVEY_TTL_SECONDS,
	type SignupSurveyContact,
} from './token'

export type KitSubscriber = {
	id: string | number | undefined
	email_address: string
}
type OfferIdentity =
	| Extract<SignupSurveyContact, { source: 'drovr' }>
	| { source: 'kit'; subscriber: KitSubscriber }

export const signupSurveyKitIdentity = (subscriber: KitSubscriber) =>
	subscriber.id && subscriber.email_address
		? {
				source: 'kit' as const,
				subscriber: {
					id: subscriber.id,
					email_address: subscriber.email_address,
				},
			}
		: undefined

export async function prepareSignupSurvey(
	grantContact: () => OfferIdentity | undefined,
	placement: SignupSurveyPlacement = 'unknown',
) {
	const secret = env.NEXTAUTH_SECRET
	if (!secret) return
	try {
		if (!(await signupSurveyEnabled())) return
		const identity = grantContact()
		if (!identity) return
		const { token, proof, cookieName, sessionId, confirmationValue } =
			issueSignupSurveyToken(
				identity.source === 'kit'
					? { secret, source: 'kit', placement }
					: { secret, ...identity, placement },
			)
		if (identity.source === 'kit') {
			// Record the provider receipt, not a local contact. A passive reader
			// must never trigger contact creation.
			after(async () => {
				// Eligibility was checked when issuing the grant. Receipt staging
				// isn't a survey answer; a second flag read could turn transient
				// latency into a terminal error. The answer endpoint rechecks live.
				try {
					await redis.set(
						signupSurveyKitEvidenceKey(sessionId),
						identity.subscriber,
						{
							ex: SIGNUP_SURVEY_TTL_SECONDS,
						},
					)
				} catch {
					await Promise.allSettled([
						redis.set(signupSurveyKitEvidenceKey(sessionId), 'failed', {
							// An ambiguous write may already have stored the receipt.
							nx: true,
							ex: SIGNUP_SURVEY_TTL_SECONDS,
						}),
						log.warn('signup-survey.evidence.write_failed', { placement }),
					])
				}
			})
		}
		return {
			token,
			placement,
			cookie: {
				name: cookieName,
				value: proof,
				httpOnly: true,
				secure: env.NODE_ENV === 'production',
				sameSite: 'strict' as const,
				path: SIGNUP_SURVEY_PATH,
				maxAge: SIGNUP_SURVEY_TTL_SECONDS,
			},
			confirmationCookie: confirmationValue
				? {
						name: cookieName,
						value: confirmationValue,
						path: '/confirm/submit',
						maxAge: SIGNUP_SURVEY_CONFIRMATION_SECONDS,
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
	const placement = signupSurveyPlacement.safeParse(
		req.headers.get(SIGNUP_SURVEY_PLACEMENT_HEADER),
	)
	const offer = await prepareSignupSurvey(
		grantContact,
		placement.success ? placement.data : 'unknown',
	)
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
	recordSignupSurveyOffer(offer.placement)
	return result
}

export function recordSignupSurveyOffer(placement: SignupSurveyPlacement) {
	void Promise.resolve()
		.then(() => log.info('signup-survey.offered', { placement }))
		.catch(() => undefined)
}

export async function resolveSignupSurveyKitContact(subscriber: KitSubscriber) {
	const [{ db }, { DrizzleCaptureMarketingRepository }] = await Promise.all([
		import('@/db/client'),
		import('@/lib/subscriber-marketing/drizzle-capture-repository'),
	])
	const repository = new DrizzleCaptureMarketingRepository(db)
	const identity =
		(await repository.findProviderIdentity('kit', String(subscriber.id))) ??
		(await repository.findProviderIdentity(
			'ai-hero',
			`doi-email:${emailEquivalenceKey(subscriber.email_address)}`,
		))
	if (!identity) return
	const contact = await repository.findContactById(identity.contactId)
	if (sameKitEmail(contact?.email, subscriber.email_address)) return contact?.id
}

function sameKitEmail(stored: string | null | undefined, accepted: string) {
	return stored?.trim().toLowerCase() === accepted.trim().toLowerCase()
}
