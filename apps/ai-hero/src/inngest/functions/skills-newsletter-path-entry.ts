import { db } from '@/db'
import { drovrContactProfileSync } from './drovr-contact-profile-sync'
import {
	isContactStopped,
	readActiveContactStops,
} from '@/lib/subscriber-marketing/contact-stop-rule'
import {
	ensureSkillsProfileState,
	enterOwnedSkillsSubscriber,
	hasExistingSkillsOwner,
} from '@/lib/subscriber-marketing/owned-skills-enrolment'
import { readOwnedSkillsAdmission } from '@/lib/subscriber-marketing/owned-skills-list-state'
import { parseDrovrSignupDeliveryConfig } from '@/lib/subscriber-marketing/drovr-doi-signup'
import { requestDrovrDoiSignup } from '@/lib/subscriber-marketing/drovr-doi-signup.server'
import { env } from '@/env.mjs'
import { kitMirrorWritesEnabled } from '@/lib/kit-mirror-writes'
import {
	emailListProvider,
	KitSubscribeError,
	subscribeToKitListWithoutFields,
} from '@/coursebuilder/email-list-provider'
import { recordOldNewsletterEnrollmentRequest } from '@/lib/subscriber-marketing/old-newsletter-exit'
import { kitWriteRetrySchedule } from '@/coursebuilder/kit-write-retry'
import { SKILLS_NEWSLETTER_SUBSCRIBED_EVENT } from '@/inngest/events/skills-newsletter'
import { inngest } from '@/inngest/inngest.server'
import { DrizzleCaptureMarketingRepository } from '@/lib/subscriber-marketing/drizzle-capture-repository'
import { createEmailCourseShadowRuntime } from '@/lib/subscriber-marketing/email-course-shadow-runtime'
import {
	deadlineTimeZoneCaptureEnabled,
	parseCourseSequenceExhaustionEnabled,
} from '@/lib/subscriber-marketing/course-sequence-exhaustion'
import {
	ensureShadowNewsletterOwnershipAssignment,
	enterSkillsNewsletterSubscriber,
	SHADOW_NEWSLETTER_BACKFILL_KIT_TAG,
	SHADOW_NEWSLETTER_KIT_SEQUENCE,
} from '@/lib/subscriber-marketing/skills-newsletter-path-entry'
import { readActiveGateDRuntimeAllowlist } from '@/lib/subscriber-marketing/value-path-gate-d-allowlist'
import {
	ownershipDecisionLog,
	parseDrovrOwnershipConfig,
} from '@/lib/subscriber-marketing/drovr-ownership'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'

import { ConvertKitApiError } from '@coursebuilder/core/providers/convertkit'
import { NonRetriableError, RetryAfterError } from 'inngest'

// Six, like drovr-events-deliver: on 2026-09-25 a production deploy made
// every run 401 at the edge for ~3 minutes; the delivery functions retried
// through it and this one (then 3) gave up. A direct-form or tag-me signup
// has nothing else that re-delivers it.
export const SKILLS_NEWSLETTER_PATH_RETRIES = 6
export const PAUSED_SEQUENCE_MAX_PROVIDER_CALLS =
	2 * (SKILLS_NEWSLETTER_PATH_RETRIES + 1)

async function throwForDurableKitRetry({
	error,
	attempt,
	maxAttempts,
	operation,
	listType,
}: {
	error: unknown
	attempt: number
	maxAttempts: number
	operation: 'shadow-sequence-probe' | 'shadow-backfill-tag'
	listType: 'sequence' | 'tag'
}): Promise<never> {
	const schedule = kitWriteRetrySchedule(error, { attempt: attempt + 1 })
	if (schedule) {
		if (attempt + 1 >= maxAttempts) {
			await log.warn('kit.write.outcome', {
				operation,
				outcome: 'exhausted',
				context: 'skills-newsletter-path-entry',
				listType,
				attempts: attempt + 1,
				providerCalls: 1,
				maxProviderCallsForOperation: maxAttempts,
				maxProviderCallsForPausedEvent: PAUSED_SEQUENCE_MAX_PROVIDER_CALLS,
				status: schedule.status,
			})
			throw error
		}

		await log.warn('kit.write.retry', {
			operation,
			context: 'skills-newsletter-path-entry',
			listType,
			attempt: attempt + 1,
			providerCalls: 1,
			maxProviderCallsForOperation: maxAttempts,
			maxProviderCallsForPausedEvent: PAUSED_SEQUENCE_MAX_PROVIDER_CALLS,
			...schedule,
		})
		throw new RetryAfterError('Kit provider retry scheduled', schedule.delayMs)
	}

	if (
		error instanceof ConvertKitApiError ||
		error instanceof KitSubscribeError
	) {
		await log.warn('kit.write.outcome', {
			operation,
			outcome: 'failed',
			context: 'skills-newsletter-path-entry',
			listType,
			attempts: attempt + 1,
			providerCalls: 1,
			status: error.status,
		})
		throw new NonRetriableError('Kit rejected background write')
	}

	throw error
}

export const skillsNewsletterPathEntry = inngest.createFunction(
	{
		// v2: the original function id registered correctly on 2026-07-15 but
		// Inngest never routed a single skills-newsletter/subscribed event to it
		// (zero runs while sibling functions from the same syncs ran). Re-keying
		// forces a fresh function record and trigger binding.
		id: 'skills-newsletter-path-entry-v2',
		retries: SKILLS_NEWSLETTER_PATH_RETRIES,
		concurrency: 1,
		// The healthy paused path performs one expected 400 plus one tag write.
		// One run per two seconds caps that path at 60 Kit calls per minute.
		// Each durable step has its own seven-attempt budget: fourteen calls
		// worst case (PAUSED_SEQUENCE_MAX_PROVIDER_CALLS).
		throttle: { limit: 1, period: '2s' },
	},
	{ event: SKILLS_NEWSLETTER_SUBSCRIBED_EVENT },
	async ({ event, step, attempt, maxAttempts }) => {
		// The event is durable: keep processing owned events after a flag rollback.
		// The flag controls admission, not the interpretation of an admitted id.
		if (event.data.contactId) {
			const input = { ...event.data, contactId: event.data.contactId }
			const enter = async (lastRead = false) => {
				const authorization = await readActiveGateDRuntimeAllowlist({ redis })
				if (
					!authorization.passed ||
					authorization.allowlist?.authorizationMode !==
						'rolling-public-enrollment'
				) {
					return {
						status: 'blocked' as const,
						reason: 'authorization-blocked',
					}
				}
				const admission = await readOwnedSkillsAdmission(
					input.contactId,
					parseDrovrSignupDeliveryConfig(env),
				)
				if (admission.status === 'unavailable')
					throw new Error('Owned Skills stop read unavailable')
				if (admission.status === 'blocked')
					return { status: 'blocked' as const, reason: 'contact-stopped' }
				if (admission.status === 'needs-profile' && !lastRead)
					return { status: 'needs-profile' as const }
				const repository = new DrizzleCaptureMarketingRepository(db)
				const ownership = parseDrovrOwnershipConfig(process.env)
				if (
					admission.status === 'doi' ||
					(admission.status === 'needs-profile' &&
						!(await hasExistingSkillsOwner(repository, input, ownership)))
				) {
					await requestDrovrDoiSignup({
						email: input.email,
						name: input.name,
						kitFormId: input.formId,
						page: input.page ?? 'https://www.aihero.dev/skills',
						optInAttribution: input.optInAttribution,
						entry: 'tag-me',
						submission: {
							id: `skills-${event.id ?? `${input.contactId}-${input.subscribedAt}`}`,
							occurredAt: input.subscribedAt,
						},
					})
					return {
						status: 'blocked' as const,
						reason:
							admission.status === 'doi'
								? 'skills-resubscribe-required'
								: 'address-unproven',
					}
				}
				return enterOwnedSkillsSubscriber({ repository, input, ownership })
			}
			let profilePush: string | undefined
			let result = await step.run('check-skills-address', () => enter())
			if (result.status === 'needs-profile') {
				await step.run('ensure-skills-profile-state', () =>
					ensureSkillsProfileState(
						new DrizzleCaptureMarketingRepository(db),
						input,
						event.id,
					),
				)
				// Bound the parent's wait, not the shared worker's retry policy.
				const receipt = await step
					.invoke('sync-skills-address', {
						function: drovrContactProfileSync,
						data: { contactId: input.contactId, reason: 'skills-admission' },
						timeout: '30s',
					})
					.catch(() => null)
				profilePush =
					receipt?.status === 'skipped' && receipt.reason === 'drovr-rejected'
						? 'refused'
						: receipt?.status ?? 'invoke-failed'
				// A refused push can still project the address, and an accepted
				// one can lag. Only the fresh list read decides admission.
				result = await step.run('read-pushed-skills-address', () => enter())
				for (const delay of ['3s', '15s', '60s']) {
					if (result.status !== 'needs-profile') break
					await step.sleep(`wait-skills-address-${delay}`, delay)
					result = await step.run(`read-skills-address-${delay}`, () =>
						enter(delay === '60s'),
					)
				}
			}
			await log.info('skills.owned-enrolment.result', {
				status: result.status,
				reason: 'reason' in result ? result.reason : undefined,
				profilePush,
				formId: input.formId,
			})
			// Course entry grants no newsletter assignment or old-sequence request.
			// Kit is a projection only, after owned access and birth are durable.
			if (result.status === 'drovr-owned' && kitMirrorWritesEnabled()) {
				await step.run('mirror-owned-skills-form', async () => {
					// This step may run long after a cached owned-entry step. Never
					// project a stale admission over a newer stop; unknown skips too.
					const mirrorAdmission = await readOwnedSkillsAdmission(
						input.contactId,
						parseDrovrSignupDeliveryConfig(env),
					)
					if (mirrorAdmission.status !== 'allow') return
					try {
						const repository = new DrizzleCaptureMarketingRepository(db)
						if (
							isContactStopped(
								await readActiveContactStops(repository, input.contactId),
							)
						)
							return
						await emailListProvider.subscribeToList({
							listId: input.formId,
							listType: 'form',
							fields: {},
							user: { email: input.email, name: input.name } as any,
						})
					} catch (error) {
						await log.warn('skills.owned-enrolment.mirror-failed', {
							error: error instanceof Error ? error.name : 'unknown',
						})
					}
				})
			}
			return result
		}
		if (!event.data.kitSubscriberId)
			throw new NonRetriableError(
				'Skills entry requires a contact id or legacy Kit alias',
			)
		const legacyInput = {
			...event.data,
			kitSubscriberId: event.data.kitSubscriberId,
		}
		await log.info('subscriber_funnel.event_received', {
			funnel: 'skills-newsletter',
			eventId: event.id,
			formId: event.data.formId,
			hasAttribution: Boolean(event.data.optInAttribution),
			hasClickId: Boolean(
				event.data.optInAttribution?.gclid ||
				event.data.optInAttribution?.gbraid ||
				event.data.optInAttribution?.wbraid,
			),
		})
		const entryResult = await step.run(
			'authorize-capture-and-plan-email-zero',
			async () => {
				// Read authorization in the same retryable step as the write so a kill
				// switch or mode change cannot leave a stale authorization snapshot.
				const allowlistDecision = await readActiveGateDRuntimeAllowlist({
					redis,
				})
				if (!allowlistDecision.passed || !allowlistDecision.allowlist) {
					await log.warn('subscriber_funnel.authorization_blocked', {
						funnel: 'skills-newsletter',
						eventId: event.id,
						reviewReasons: allowlistDecision.reviewReasons,
					})
					return {
						status: 'blocked',
						reviewReasons: allowlistDecision.reviewReasons,
					}
				}
				await log.info('subscriber_funnel.authorization_allowed', {
					funnel: 'skills-newsletter',
					eventId: event.id,
					authorizationMode: allowlistDecision.allowlist.authorizationMode,
				})
				const drovrOwnership = parseDrovrOwnershipConfig(process.env)
				const result = await enterSkillsNewsletterSubscriber({
					repository: new DrizzleCaptureMarketingRepository(db),
					shadowObserver: createEmailCourseShadowRuntime({
						database: db,
					}).observeSignup,
					allowlist: allowlistDecision.allowlist,
					input: legacyInput,
					allowWrite: true,
					sequenceExhaustionEnabled: parseCourseSequenceExhaustionEnabled(
						process.env.AIH_COURSE_SEQUENCE_EXHAUSTION_V1_ENABLED,
					),
					deadlineTimeZoneCaptureEnabled: deadlineTimeZoneCaptureEnabled(
						process.env,
					),
					drovrOwnership,
				})
				await log.info('subscriber_funnel.entry_result', {
					funnel: 'skills-newsletter',
					eventId: event.id,
					contactId: result.contactId,
					captureEventId: result.captureEventId,
					status: result.status,
					emailZeroPlanned: result.entry.counts.planned,
					blocked: result.entry.counts.blocked,
					reviewReasons: result.entry.results.flatMap(
						(item) => item.reviewReasons,
					),
					ownership: ownershipDecisionLog(drovrOwnership, event.data.email),
					deployment: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8),
				})
				await log.info('subscriber_funnel.signup_entry_completed', {
					funnel: 'skills-newsletter',
					signupsCaptured: 1,
					contactsPersisted: 1,
					emailZeroPlanned: result.entry.counts.planned,
					blocked: result.entry.counts.blocked,
					idempotentNoop: result.entry.counts.idempotentNoop,
				})
				if (
					event.data.source === 'signup-gap-replay' ||
					event.data.source === 'learner-flow-unstick'
				) {
					await log.info('subscriber_funnel.signup_gap_replay_received', {
						funnel: 'skills-newsletter',
						replayEventsReceived: 1,
						emailZeroPlanned: result.entry.counts.planned,
						blocked: result.entry.counts.blocked,
						idempotentNoop: result.entry.counts.idempotentNoop,
						...(event.data.signupGapLiveness ?? {}),
					})
				}
				return result
			},
		)

		// A blocked entry never became a course subscriber, so it must not be added
		// to the newsletter either. Gate D is the only authorization gate here.
		// The authorization-blocked branch above returns a narrower shape with no
		// contactId, so test for that rather than the status string.
		if (!entryResult || !('contactId' in entryResult)) {
			return entryResult
		}
		if (entryResult.status === 'blocked') {
			return entryResult
		}
		// A held signup is captured only. Its owner is decided on the replay,
		// so neither the paused legacy sequence probe nor its backfill tag runs.
		if (entryResult.status === 'held') {
			await log.info('subscriber_funnel.legacy_newsletter_enrollment_skipped', {
				funnel: 'skills-newsletter',
				eventId: event.id,
				contactId: entryResult.contactId,
				reason: 'held',
			})
			return entryResult
		}
		// drovr-owned contacts enter the shadow-newsletter actor through the
		// durable Stage 3 handoffs. Do not probe Kit's paused legacy sequence or
		// apply its backfill tag for them; both would create a second owner.
		if (entryResult.status === 'drovr-owned') {
			const assignment = await step.run(
				'assign-shadow-newsletter-owner',
				async () => {
					const repository = new DrizzleCaptureMarketingRepository(db)
					const providerIdentity = await repository.findProviderIdentity(
						'kit',
						legacyInput.kitSubscriberId,
					)
					if (
						!providerIdentity ||
						providerIdentity.contactId !== entryResult.contactId
					) {
						throw new Error(
							'Kit identity missing for shadow newsletter assignment',
						)
					}
					return ensureShadowNewsletterOwnershipAssignment({
						repository,
						contactId: entryResult.contactId,
						providerIdentityId: providerIdentity.id,
						kitSubscriberId: legacyInput.kitSubscriberId,
						email: event.data.email,
						name: event.data.name,
						occurredAt: event.data.subscribedAt,
						source: 'drovr-owned-signup',
					})
				},
			)
			if (assignment?.eventType === 'newsletter.admission.held') {
				await log.info('subscriber_funnel.newsletter_admission_held', {
					contactId: entryResult.contactId,
					holdEventId: assignment.id,
				})
				return { ...entryResult, newsletter: 'held' as const }
			}
			await log.info('subscriber_funnel.legacy_newsletter_enrollment_skipped', {
				funnel: 'skills-newsletter',
				eventId: event.id,
				contactId: entryResult.contactId,
				reason: 'drovr-owned',
			})
			return entryResult
		}

		await step.run('record-old-newsletter-enrollment-request', () =>
			recordOldNewsletterEnrollmentRequest({
				repository: new DrizzleCaptureMarketingRepository(db),
				contactId: entryResult.contactId,
				kitSubscriberId: legacyInput.kitSubscriberId,
				email: event.data.email,
				eventId:
					event.id ??
					`skills-form:${event.data.formId}:subscriber:${event.data.kitSubscriberId}`,
				now: new Date().toISOString(),
			}),
		)

		// Owned entry, birth facts, and the legacy request above survive the cut.
		if (!kitMirrorWritesEnabled()) return entryResult

		const user = {
			email: event.data.email,
			name: event.data.name,
		} as Parameters<typeof emailListProvider.subscribeToList>[0]['user']
		const configuredMaxAttempts =
			maxAttempts ?? SKILLS_NEWSLETTER_PATH_RETRIES + 1

		await step.run('log-shadow-sequence-logical-operation', () =>
			log.info('kit.write.logical_operation', {
				operation: 'shadow-sequence-probe',
				logicalOperations: 1,
				context: 'skills-newsletter-path-entry',
				listType: 'sequence',
				providerCallInvariant: 'one-call-per-step-attempt',
				maxProviderCallsForPausedEvent: PAUSED_SEQUENCE_MAX_PROVIDER_CALLS,
			}),
		)

		// The sequence probe and fallback tag are separate durable steps. When the
		// tag retries, Inngest reuses the completed 400 probe instead of repeating it.
		const sequenceResult = await step.run(
			'probe-shadow-newsletter-sequence',
			async () => {
				try {
					await subscribeToKitListWithoutFields({
						listId: SHADOW_NEWSLETTER_KIT_SEQUENCE,
						listType: 'sequence',
						user,
					})
					await log.info('kit.write.outcome', {
						operation: 'shadow-sequence-probe',
						outcome: attempt > 0 ? 'recovered' : 'succeeded',
						context: 'skills-newsletter-path-entry',
						listType: 'sequence',
						attempts: attempt + 1,
						providerCalls: 1,
					})
					return { status: 'subscribed' as const }
				} catch (error) {
					if (error instanceof ConvertKitApiError && error.status === 400) {
						await log.info('kit.write.outcome', {
							operation: 'shadow-sequence-probe',
							outcome: 'deferred',
							context: 'skills-newsletter-path-entry',
							listType: 'sequence',
							attempts: attempt + 1,
							providerCalls: 1,
							status: 400,
						})
						return { status: 'deferred' as const }
					}
					return throwForDurableKitRetry({
						error,
						attempt,
						maxAttempts: configuredMaxAttempts,
						operation: 'shadow-sequence-probe',
						listType: 'sequence',
					})
				}
			},
		)

		if (sequenceResult.status === 'deferred') {
			await step.run('log-shadow-backfill-logical-operation', () =>
				log.info('kit.write.logical_operation', {
					operation: 'shadow-backfill-tag',
					logicalOperations: 1,
					context: 'skills-newsletter-path-entry',
					listType: 'tag',
					providerCallInvariant: 'one-call-per-step-attempt',
					maxProviderCallsForPausedEvent: PAUSED_SEQUENCE_MAX_PROVIDER_CALLS,
				}),
			)
			await step.run('tag-shadow-newsletter-backfill', async () => {
				try {
					await subscribeToKitListWithoutFields({
						listId: SHADOW_NEWSLETTER_BACKFILL_KIT_TAG,
						listType: 'tag',
						user,
					})
					await log.info('kit.write.outcome', {
						operation: 'shadow-backfill-tag',
						outcome: attempt > 0 ? 'recovered' : 'succeeded',
						context: 'skills-newsletter-path-entry',
						listType: 'tag',
						attempts: attempt + 1,
						providerCalls: 1,
					})
					return { status: 'tagged' as const }
				} catch (error) {
					return throwForDurableKitRetry({
						error,
						attempt,
						maxAttempts: configuredMaxAttempts,
						operation: 'shadow-backfill-tag',
						listType: 'tag',
					})
				}
			})
			await step.run('log-shadow-newsletter-deferred', () =>
				log.info('subscriber_funnel.shadow_newsletter_deferred', {
					funnel: 'skills-newsletter',
					eventId: event.id,
					contactId: entryResult.contactId,
					kitSequenceId: SHADOW_NEWSLETTER_KIT_SEQUENCE,
					kitBackfillTagId: SHADOW_NEWSLETTER_BACKFILL_KIT_TAG,
				}),
			)
		} else {
			await step.run('log-shadow-newsletter-subscribed', () =>
				log.info('subscriber_funnel.shadow_newsletter_subscribed', {
					funnel: 'skills-newsletter',
					eventId: event.id,
					kitSequenceId: SHADOW_NEWSLETTER_KIT_SEQUENCE,
					contactId: entryResult.contactId,
				}),
			)
		}

		return entryResult
	},
)
