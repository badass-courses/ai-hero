import { env } from '@/env.mjs'
import { SKILLS_COURSE_LESSON_ONE_RECOVERY_REQUESTED_EVENT } from '@/inngest/events/skills-newsletter'
import { inngest } from '@/inngest/inngest.server'
import { readSkillsCourseProgress } from '@/lib/skills-course/course-progress.server'
import { buildSkillsCourseLessonOneEmail } from '@/lib/skills-course/lesson-one-email'
import {
	firstActiveStop,
	activeContactStops,
	readContactStopSignals,
} from '@/lib/subscriber-marketing/contact-stop-rule'
import { DrizzleCaptureMarketingRepository } from '@/lib/subscriber-marketing/drizzle-capture-repository'
import { readDrovrEmailDelivery } from '@/lib/subscriber-marketing/drovr-email-delivery'
import { readCourseEnteredAt } from '@/lib/skills-course/recovery-standing'
import {
	findJourneyOwnerAssignment,
	isDrovrOwnedIntent,
	isOnDrovrSkillsCourse,
} from '@/lib/subscriber-marketing/drovr-ownership'
import {
	DROVR_AUTHORITY_TENANT_ID,
	drovrApiKeyForTenant,
} from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import { resolveDrovrApiBaseUrl } from '@/lib/subscriber-marketing/drovr-unsubscribe-page'
import {
	readSkillsCourseRecoveryDelivery,
	sendSkillsCourseRecoveryDelivery,
} from '@/lib/subscriber-marketing/skills-course-recovery-delivery'
import { getValuePathAnswerPages } from '@/lib/subscriber-marketing/value-path-answer-page'
import {
	isValuePathIntentCompleted,
	valuePathIntentCompletedAt,
} from '@/lib/subscriber-marketing/value-path-completion'
import { buildValuePathEmailPersonalization } from '@/lib/subscriber-marketing/value-path-email-executor'
import {
	SKILLS_WORKFLOW_EMAIL_ZERO,
	SKILLS_WORKFLOW_VALUE_PATH,
} from '@/lib/subscriber-marketing/skills-newsletter-path-entry'
import type { SideEffectIntent } from '@/lib/subscriber-marketing/types'
import { log } from '@/server/logger'
import { RetryAfterError } from 'inngest'

import { db } from '@/db'

export const SKILLS_COURSE_RECOVERY_RETRIES = 12
export const SKILLS_COURSE_RECOVERY_IDENTITY_RETRY_MS = 5 * 60 * 1000
export const SKILLS_COURSE_RECOVERY_DELIVERY_RETRY_MS = 5 * 60 * 1000
// drovr accepted the send but delivery confirmation lags behind broadcasts.
// Microsoft-bound mail waited up to 3.5 h during the C5 L5 to L7 broadcasts
// (12,521 s), so pending waits 12 × 30 min = 6 h. Bring it back down once
// drovr's per-provider send lanes drain Microsoft in minutes.
export const SKILLS_COURSE_RECOVERY_DROVR_PENDING_RETRY_MS = 30 * 60 * 1000

/**
 * Resolves the contact directly, or by Kit alias for older queued requests.
 * The event carries no email, and the function never enrolls a Kit sequence.
 */
export const skillsCourseLessonOneRecovery = inngest.createFunction(
	{
		id: 'skills-course-lesson-one-recovery',
		name: 'Skills Course - Recover Lesson One',
		retries: SKILLS_COURSE_RECOVERY_RETRIES,
		concurrency: 1,
		idempotency: 'event.data.recoveryKey',
		onFailure: async ({ event }) => {
			await log.error('skills.course.lesson_one_recovery_failed', {
				requestId: recoveryRequestId(event.data.event),
				outcome: 'retries-exhausted',
			})
		},
	},
	{ event: SKILLS_COURSE_LESSON_ONE_RECOVERY_REQUESTED_EVENT },
	async ({ event, step }) => {
		const identity = await step.run(
			'wait-for-trusted-recovery-identity-and-canonical-send',
			async () => {
				const repository = new DrizzleCaptureMarketingRepository(db)
				const contactId =
					event.data.contactId ??
					(
						await repository.findProviderIdentity(
							'kit',
							event.data.kitSubscriberId,
						)
					)?.contactId
				const contact = contactId
					? await repository.findContactById(contactId)
					: undefined
				if (!contact?.email) {
					return retryIdentity(event.data.requestId, 'identity-not-ready')
				}

				// A stop recorded after the request was queued still wins: no send.
				// An unreadable stop state throws, and the step retries.
				if (
					await readRecoveryStop(repository, contact.id, event.data.requestedAt)
				) {
					return {
						contactId: contact.id,
						sendRequired: false,
						outcome: 'contact-stopped' as const,
					}
				}

				// A drovr-owned contact's lesson one may go out through PostShiba,
				// where ai-hero holds no intent: ask drovr (#412). The automatic
				// recovery verifies or waits, never resends on drovr's side, and
				// never falls back to a send while drovr is unreadable. A legacy
				// contact (drovr reads it as not-started) keeps the path below.
				const drovrOwned =
					event.data.drovrCourse ||
					(await isOnDrovrSkillsCourse(repository, contact.id))
				let requireLocalCompletion = false
				if (drovrOwned) {
					const read = await readDrovrEmailDelivery({
						contactId: contact.id,
						email: SKILLS_WORKFLOW_EMAIL_ZERO,
						config: {
							baseUrl: resolveDrovrApiBaseUrl({
								DROVR_API_BASE_URL: process.env.DROVR_API_BASE_URL,
								DROVR_SHADOW_INGEST_URL: process.env.DROVR_SHADOW_INGEST_URL,
							}),
							apiKey: drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID),
						},
					})
					if (!read.ok) {
						return retryIdentity(
							event.data.requestId,
							'drovr-delivery-unreadable',
						)
					}
					if (read.delivery.status === 'delivered') {
						return {
							contactId: contact.id,
							sendRequired: false,
							outcome: 'drovr-delivered' as const,
						}
					}
					if (read.delivery.status === 'pending') {
						return retryIdentity(event.data.requestId, 'drovr-send-pending')
					}
					if (read.delivery.status === 'not-started') {
						// A later signup form can leave a DOI request without starting
						// a course. Never override an observed actor or assigned owner.
						if (
							event.data.drovrCourse ||
							(await findJourneyOwnerAssignment(repository, contact.id))
						)
							return retryIdentity(
								event.data.requestId,
								'drovr-send-not-started',
							)
						requireLocalCompletion = true
					}
					// not-routed keeps the existing legacy path.
				}

				const intents =
					await repository.findValuePathEmailSideEffectIntentsByContact(
						contact.id,
					)
				const canonicalIntent = findCanonicalEmailZeroIntent(intents)
				if (
					requireLocalCompletion &&
					(!canonicalIntent ||
						canonicalIntent.status !== 'completed' ||
						isDrovrOwnedIntent(canonicalIntent))
				)
					return retryIdentity(event.data.requestId, 'drovr-send-not-started')
				if (!canonicalIntent) {
					return retryIdentity(event.data.requestId, 'canonical-send-not-ready')
				}
				if (
					canonicalIntent.status === 'pending' ||
					(canonicalIntent.status === 'failed' &&
						canonicalIntent.metadata.retryable === true)
				) {
					return retryIdentity(event.data.requestId, 'canonical-send-pending')
				}

				if (canonicalIntent.status === 'completed') {
					const completedAt = valuePathIntentCompletedAt(canonicalIntent)
					if (!isValuePathIntentCompleted(canonicalIntent) || !completedAt) {
						return retryIdentity(
							event.data.requestId,
							'canonical-completion-unproven',
						)
					}
					return {
						contactId: contact.id,
						sendRequired: completedAt < event.data.requestedAt,
					}
				}

				return { contactId: contact.id, sendRequired: true }
			},
		)

		if (!identity.sendRequired) {
			const outcome =
				'outcome' in identity && identity.outcome
					? identity.outcome
					: ('canonical-send-completed' as const)
			await step.run('log-canonical-send-satisfied-recovery', () =>
				log.info('skills.course.lesson_one_recovery_satisfied', {
					requestId: event.data.requestId,
					outcome,
				}),
			)
			return {
				success: true as const,
				requestId: event.data.requestId,
				outcome,
			}
		}

		const delivery = await step.run('send-lesson-one-recovery', async () => {
			const repository = new DrizzleCaptureMarketingRepository(db)
			const contact = await repository.findContactById(identity.contactId)
			if (!contact?.email) {
				throw new RetryAfterError(
					'Recovery identity is not ready',
					SKILLS_COURSE_RECOVERY_IDENTITY_RETRY_MS,
				)
			}

			// No committed fallback (sec-037): unset means personalization fails.
			const pathTokenSecret = process.env.AI_HERO_VALUE_PATH_TOKEN_SECRET
			const personalization = buildValuePathEmailPersonalization({
				contactId: contact.id,
				kitSubscriberId: event.data.kitSubscriberId,
				valuePathSlug: SKILLS_WORKFLOW_VALUE_PATH,
				emailResourceId: SKILLS_WORKFLOW_EMAIL_ZERO,
				answerPages: await getValuePathAnswerPages(),
				baseUrl: process.env.NEXT_PUBLIC_URL ?? 'https://www.aihero.dev',
				pathTokenSecret,
			})
			if (!personalization.passed) {
				throw new Error('Course recovery personalization is unavailable')
			}

			const email = buildSkillsCourseLessonOneEmail(
				personalization.fields as Record<string, string>,
				await readSkillsCourseProgress(contact.id),
			)
			const postmarkToken = process.env.POSTMARK_API_KEY ?? ''
			let readback
			try {
				readback = await readSkillsCourseRecoveryDelivery({
					correlationId: event.data.requestId,
					postmarkToken,
				})
			} catch {
				// Never replay while provider acceptance is unknown. A retry must first
				// prove that this correlation id is absent from Postmark.
				throw deliveryRetry()
			}
			if (readback.found) {
				return {
					delivered: true as const,
					providerCorrelationId: event.data.requestId,
					messageId: readback.messageId,
					via: 'readback' as const,
				}
			}

			// The first step's verdict is memoized, so a retry of this step would
			// reuse it: re-read the stops right before every provider send.
			if (
				await readRecoveryStop(repository, contact.id, event.data.requestedAt)
			) {
				return {
					delivered: false as const,
					outcome: 'contact-stopped' as const,
				}
			}

			try {
				const delivery = await sendSkillsCourseRecoveryDelivery({
					correlationId: event.data.requestId,
					to: contact.email,
					...email,
					replyTo: env.NEXT_PUBLIC_SUPPORT_EMAIL,
					from: `${env.NEXT_PUBLIC_SITE_TITLE} <${env.NEXT_PUBLIC_SUPPORT_EMAIL}>`,
					postmarkToken,
				})
				return {
					delivered: true as const,
					providerCorrelationId: event.data.requestId,
					messageId: delivery.messageId,
					via: 'send' as const,
				}
			} catch {
				// The POST may have been accepted before the response was lost. Delay,
				// then force Postmark metadata readback before another send attempt.
				throw deliveryRetry()
			}
		})

		if (!delivery.delivered) {
			await step.run('log-stopped-lesson-one-recovery', () =>
				log.info('skills.course.lesson_one_recovery_satisfied', {
					requestId: event.data.requestId,
					outcome: delivery.outcome,
				}),
			)
			return {
				success: true as const,
				requestId: event.data.requestId,
				outcome: delivery.outcome,
			}
		}

		await step.run('log-lesson-one-recovery', () =>
			log.info('skills.course.lesson_one_resent', {
				requestId: event.data.requestId,
				outcome: 'sent',
			}),
		)
		return { success: true as const, requestId: event.data.requestId }
	},
)

/**
 * The contact's active stop for this recovery, if any. The request is the
 * planned work: only a fresh double opt-in confirmation (the one writer of
 * `contact.resubscribed`) recorded at or before `requestedAt` lifts an
 * unsubscribe. A lift after the request never revives it, and a Kit-side
 * reactivation is not a lift at all. Throws when the stops are unreadable.
 */
async function readRecoveryStop(
	repository: DrizzleCaptureMarketingRepository,
	contactId: string,
	requestedAt: string,
) {
	const { signals } = await readContactStopSignals(repository, contactId)
	const stop = firstActiveStop(activeContactStops(signals, requestedAt))
	if (stop || !signals.some(({ kind }) => kind === 'unsubscribed')) return stop
	// Even a lift before the request can't revive work from an earlier course.
	const enteredAt = await readCourseEnteredAt(repository, contactId)
	return firstActiveStop(activeContactStops(signals, enteredAt))
}

async function retryIdentity(
	requestId: string,
	reason:
		| 'identity-not-ready'
		| 'canonical-send-not-ready'
		| 'canonical-send-pending'
		| 'canonical-completion-unproven'
		| 'drovr-delivery-unreadable'
		| 'drovr-send-pending'
		| 'drovr-send-not-started',
): Promise<never> {
	await log.warn('skills.course.lesson_one_recovery_retrying', {
		requestId,
		reason,
	})
	throw new RetryAfterError(
		'Recovery identity is not ready',
		reason === 'drovr-send-pending'
			? SKILLS_COURSE_RECOVERY_DROVR_PENDING_RETRY_MS
			: SKILLS_COURSE_RECOVERY_IDENTITY_RETRY_MS,
	)
}

function findCanonicalEmailZeroIntent(intents: SideEffectIntent[]) {
	return intents.find(
		(intent) =>
			intent.metadata.valuePathSlug === SKILLS_WORKFLOW_VALUE_PATH &&
			intent.metadata.emailResourceId === SKILLS_WORKFLOW_EMAIL_ZERO,
	)
}

function recoveryRequestId(value: unknown) {
	if (!value || typeof value !== 'object' || !('data' in value)) {
		return 'unresolved-request'
	}
	const data = value.data
	if (!data || typeof data !== 'object' || !('requestId' in data)) {
		return 'unresolved-request'
	}
	return typeof data.requestId === 'string'
		? data.requestId
		: 'unresolved-request'
}

function deliveryRetry() {
	return new RetryAfterError(
		'Skills course recovery delivery needs provider readback',
		SKILLS_COURSE_RECOVERY_DELIVERY_RETRY_MS,
	)
}
