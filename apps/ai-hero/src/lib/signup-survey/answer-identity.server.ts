import { redis } from '@/server/redis-client'

import {
	resolveSignupSurveyKitContact,
	type KitSubscriber,
} from './offer.server'
import {
	readSignupSurveyIdentity,
	signupSurveyIdentityKey,
	signupSurveyKitEvidenceKey,
} from './request-state.server'
import { SIGNUP_SURVEY_TTL_SECONDS } from './token'

export function readKitSignupEvidence(sessionId: string) {
	return redis.get<KitSubscriber | 'failed'>(
		signupSurveyKitEvidenceKey(sessionId),
	)
}

export async function resolveKitAnswerContact(
	sessionId: string,
	evidence: KitSubscriber,
) {
	const prior = await readSignupSurveyIdentity(sessionId)
	if (prior) return prior
	const contactId = await resolveSignupSurveyKitContact(evidence)
	if (contactId) {
		await redis.set(signupSurveyIdentityKey(sessionId), contactId, {
			ex: SIGNUP_SURVEY_TTL_SECONDS,
			nx: true,
		})
	}
	return contactId
}

export async function signupSurveySessionEmail() {
	const { getServerAuthSession } = await import('@/server/auth')
	return (await getServerAuthSession().catch(() => null))?.session?.user?.email
}

export function matchesSignupSurveyEmail(
	accepted: string | undefined | null,
	session: string | undefined | null,
) {
	return Boolean(
		accepted &&
		session &&
		accepted.trim().toLowerCase() === session.trim().toLowerCase(),
	)
}

export async function isSignedInForDrovrSurvey(
	contactId: string,
	email: string,
) {
	const { db } = await import('@/db/client')
	const { contact } = await import('@/db/schema')
	const { eq } = await import('drizzle-orm')
	const stored = await db.query.contact.findFirst({
		where: eq(contact.id, contactId),
		columns: { email: true },
	})
	return matchesSignupSurveyEmail(stored?.email, email)
}
