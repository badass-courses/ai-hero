import { NextRequest } from 'next/server'
import { env } from '@/env.mjs'
import {
	attachSignupSurveyContact,
	saveSignupSurveyAnswer,
} from '@/lib/signup-survey/answers.server'
import {
	isSignedInForDrovrSurvey,
	matchesSignupSurveyEmail,
	readKitSignupEvidence,
	resolveKitAnswerContact,
	signupSurveySessionEmail,
} from '@/lib/signup-survey/answer-identity.server'
import {
	SIGNUP_SURVEY_HEADER,
	signupSurveyEvent,
} from '@/lib/signup-survey/contract'
import { signupSurveyEnabled } from '@/lib/signup-survey/enabled.server'
import {
	admitSignupSurveyRequest,
	admitSignupSurveyStepOutcome,
	claimSignupSurveyTelemetry,
	markSignupSurveyOwnership,
	readSignupSurveyOwnership,
	settleSignupSurveyAnswer,
} from '@/lib/signup-survey/request-state.server'
import { readSignupSurveyToken } from '@/lib/signup-survey/token'
import { log } from '@/server/logger'
import { withSkill } from '@/server/with-skill'

export const POST = withSkill(async (req: NextRequest) => {
	const grant = readSignupSurveyToken({
		secret: env.NEXTAUTH_SECRET,
		token: req.headers.get(SIGNUP_SURVEY_HEADER),
		proof: (cookieName) => req.cookies.get(cookieName)?.value,
	})
	if (!grant) return new Response(null, { status: 401 })
	let context:
		| { contactId?: string; step: number; placement: typeof grant.placement }
		| undefined
	let reservation: { step: number; claim: string } | undefined
	try {
		if (!(await signupSurveyEnabled()))
			return new Response(null, { status: 404 })

		// The request can describe a step but never choose a contact or an email.
		const payload: unknown = await req.json().catch(() => null)
		const parsed = signupSurveyEvent.safeParse(payload)
		if (!parsed.success) return new Response(null, { status: 400 })
		const event = parsed.data
		if (!(await admitSignupSurveyRequest(grant.sessionId)))
			return new Response(null, { status: 429 })

		const evidence =
			grant.source === 'kit' && event.action === 'answered'
				? await readKitSignupEvidence(grant.sessionId)
				: undefined
		if (grant.source === 'kit' && event.action === 'answered' && !evidence) {
			if (await claimSignupSurveyTelemetry(grant.sessionId, 'evidence-pending'))
				await log
					.warn('signup-survey.answer.evidence_pending', {
						step: event.step,
						placement: grant.placement,
					})
					.catch(() => undefined)
			return new Response(null, { status: 425 })
		}
		if (event.action === 'answered' || event.action === 'skipped') {
			const admission = await admitSignupSurveyStepOutcome(
				grant.sessionId,
				event.step,
				event.action,
			)
			if (admission.status === 'ignored')
				return new Response(null, { status: 204 })
			if (admission.status === 'busy')
				return new Response(null, {
					status: 503,
					headers: { 'Retry-After': '1' },
				})
			if (admission.claim)
				reservation = { step: event.step, claim: admission.claim }
		}

		context = { step: event.step, placement: grant.placement }
		if (
			grant.source === 'drovr' &&
			(await readSignupSurveyOwnership(grant.sessionId)) === grant.contactId
		)
			context.contactId = grant.contactId
		if (event.action === 'answered') {
			const email = await signupSurveySessionEmail()
			let verifiedContactId: string | undefined
			let contactId: string | undefined
			if (grant.source === 'drovr') {
				contactId = grant.contactId
				if (email && (await isSignedInForDrovrSurvey(contactId, email)))
					await markSignupSurveyOwnership(grant.sessionId, contactId)
				if ((await readSignupSurveyOwnership(grant.sessionId)) === contactId)
					verifiedContactId = contactId
			} else if (evidence && evidence !== 'failed') {
				if (matchesSignupSurveyEmail(evidence.email_address, email)) {
					contactId = await resolveKitAnswerContact(grant.sessionId, evidence)
					verifiedContactId = contactId
				}
				if (
					email &&
					!contactId &&
					(await claimSignupSurveyTelemetry(
						grant.sessionId,
						'identity-unresolved',
					))
				)
					await log
						.warn('signup-survey.answer.identity_unresolved', context)
						.catch(() => undefined)
			}
			if (verifiedContactId) context.contactId = verifiedContactId
			const result = await saveSignupSurveyAnswer(
				grant,
				event,
				verifiedContactId,
			)
			const saved = reservation
			reservation = undefined
			if (saved)
				await settleSignupSurveyAnswer(
					grant.sessionId,
					saved.step,
					saved.claim,
					true,
				)
			// Confirmation can overlap the insert. Whichever completes last sees
			// the other half, so a racing answer doesn't miss the association.
			const verifiedAfterSave =
				verifiedContactId ??
				(grant.source === 'drovr' &&
				(await readSignupSurveyOwnership(grant.sessionId)) === grant.contactId
					? grant.contactId
					: undefined)
			if (verifiedAfterSave)
				await attachSignupSurveyContact(
					grant.sessionId,
					verifiedAfterSave,
					grant.source === 'drovr' ? grant.formId : undefined,
				)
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
		if (reservation) {
			await settleSignupSurveyAnswer(
				grant.sessionId,
				reservation.step,
				reservation.claim,
				false,
			).catch(() => undefined)
		}
		await log
			.warn('signup-survey.save.failed', context ?? {})
			.catch(() => undefined)
		return new Response(null, { status: 503, headers: { 'Retry-After': '1' } })
	}
})
