import { NextRequest } from 'next/server'
import { env } from '@/env.mjs'
import {
	attachSignupSurveyContact,
	hasSignupSurveyAnswer,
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
	SIGNUP_SURVEY_STEP_LEASE_SECONDS,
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
	const unavailable = () =>
		new Response(null, { status: 503, headers: { 'Retry-After': '1' } })
	try {
		if (!(await signupSurveyEnabled()))
			return new Response(null, { status: 404 })
	} catch {
		await log
			.warn('signup-survey.flag.unavailable', { placement: grant.placement })
			.catch(() => undefined)
		return unavailable()
	}

	const payload: unknown = await req.json().catch(() => null)
	const parsed = signupSurveyEvent.safeParse(payload)
	if (!parsed.success) return new Response(null, { status: 400 })
	const event = parsed.data
	const context: {
		contactId?: string
		step: number
		placement: typeof grant.placement
	} = { step: event.step, placement: grant.placement }
	const warn = (kind: string) =>
		log.warn(`signup-survey.${kind}`, context).catch(() => undefined)
	try {
		if (!(await admitSignupSurveyRequest(grant.sessionId)))
			return new Response(null, { status: 429 })
	} catch {
		await warn('rate_limit.unavailable')
		return unavailable()
	}

	let reservation: string | undefined
	let failure =
		event.action === 'answered'
			? 'answer.prepare_failed'
			: `${event.action}.failed`
	try {
		const evidence =
			grant.source === 'kit' && event.action === 'answered'
				? await readKitSignupEvidence(grant.sessionId)
				: undefined
		if (grant.source === 'kit' && event.action === 'answered' && !evidence) {
			if (await claimSignupSurveyTelemetry(grant.sessionId, 'evidence-pending'))
				await warn('answer.evidence_pending')
			return new Response(null, { status: 425 })
		}
		if (event.action !== 'answered') {
			if (event.action === 'skipped') {
				if (await hasSignupSurveyAnswer(grant.sessionId, event.step))
					return new Response(null, { status: 204 })
				const admission = await admitSignupSurveyStepOutcome(
					grant.sessionId,
					event.step,
					'skipped',
				)
				if (admission.status === 'ignored')
					return new Response(null, { status: 204 })
				if (admission.status === 'busy')
					return new Response(null, {
						status: 503,
						headers: {
							'Retry-After': String(SIGNUP_SURVEY_STEP_LEASE_SECONDS),
						},
					})
			}
			if (
				grant.source === 'drovr' &&
				(await readSignupSurveyOwnership(grant.sessionId)) === grant.contactId
			)
				context.contactId = grant.contactId
			const key =
				event.action === 'dismissed'
					? event.action
					: (`${event.action}:${event.step}` as const)
			if (await claimSignupSurveyTelemetry(grant.sessionId, key))
				await log
					.info(
						event.action === 'dismissed'
							? 'signup-survey.dismissed'
							: `signup-survey.step.${event.action}`,
						context,
					)
					.catch(() => undefined)
			return new Response(null, { status: 204 })
		}

		const email = await signupSurveySessionEmail()
		let verifiedContactId: string | undefined
		if (grant.source === 'drovr') {
			if (
				email &&
				(await isSignedInForDrovrSurvey(grant.contactId, email)) &&
				(await markSignupSurveyOwnership(grant.sessionId, grant.contactId)) ===
					'OK'
			)
				await log
					.info('signup-survey.link.bound', {
						...context,
						contactId: grant.contactId,
					})
					.catch(() => undefined)
			if (
				(await readSignupSurveyOwnership(grant.sessionId)) === grant.contactId
			)
				verifiedContactId = grant.contactId
		} else if (evidence && evidence !== 'failed') {
			if (matchesSignupSurveyEmail(evidence.email_address, email))
				verifiedContactId = await resolveKitAnswerContact(
					grant.sessionId,
					evidence,
				)
			if (
				email &&
				!verifiedContactId &&
				(await claimSignupSurveyTelemetry(
					grant.sessionId,
					'identity-unresolved',
				))
			)
				await warn('answer.identity_unresolved')
		}
		if (verifiedContactId) context.contactId = verifiedContactId
		const admission = await admitSignupSurveyStepOutcome(
			grant.sessionId,
			event.step,
			'answered',
		)
		if (admission.status === 'ignored')
			return new Response(null, { status: 204 })
		if (admission.status === 'busy') return unavailable()
		reservation = admission.claim
		failure = 'save.failed'
		const result = await saveSignupSurveyAnswer(grant, event, verifiedContactId)
		const claim = reservation
		reservation = undefined

		// SQL is authoritative. Neither Redis settlement nor linking can turn
		// a committed answer into a failed save.
		if (result === 'inserted') {
			await log
				.info('signup-survey.step.answered', context)
				.catch(() => undefined)
			if (verifiedContactId)
				await log
					.info('signup-survey.link.attached', { ...context, rows: 1 })
					.catch(() => undefined)
		}
		if (claim)
			await settleSignupSurveyAnswer(
				grant.sessionId,
				event.step,
				claim,
				true,
			).catch(() => warn('answer.settle_failed'))
		try {
			// Whichever of confirmation and insert finishes last sees the other half.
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
					undefined,
					{ step: event.step, placement: grant.placement },
				)
		} catch {
			await warn('answer.link_failed')
		}
		return new Response(null, { status: 204 })
	} catch {
		if (reservation)
			await settleSignupSurveyAnswer(
				grant.sessionId,
				event.step,
				reservation,
				false,
			).catch(() => warn('answer.settle_failed'))
		await warn(failure)
		return unavailable()
	}
})
