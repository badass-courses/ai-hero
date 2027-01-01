import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	buildPersonalization: vi.fn(),
	findContactById: vi.fn(),
	findContactEventsByType: vi.fn(),
	readDrovrDelivery: vi.fn(),
	readProgress: vi.fn(),
	findProviderIdentity: vi.fn(),
	findValuePathEmailSideEffectIntentsByContact: vi.fn(),
	getAnswerPages: vi.fn(),
	log: {
		error: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
	},
	readDelivery: vi.fn(),
	sendDelivery: vi.fn(),
}))

vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/env.mjs', () => ({
	env: {
		NEXT_PUBLIC_SITE_TITLE: 'AI Hero',
		NEXT_PUBLIC_SUPPORT_EMAIL: 'support@aihero.dev',
	},
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: vi.fn(
			(config: unknown, _trigger: unknown, handler: unknown) => ({
				config,
				handler,
			}),
		),
	},
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {
		findContactById = mocks.findContactById
		findContactEventsByType = mocks.findContactEventsByType
		findProviderIdentity = mocks.findProviderIdentity
		findValuePathEmailSideEffectIntentsByContact =
			mocks.findValuePathEmailSideEffectIntentsByContact
	},
}))
vi.mock('@/lib/subscriber-marketing/skills-course-recovery-delivery', () => ({
	readSkillsCourseRecoveryDelivery: mocks.readDelivery,
	sendSkillsCourseRecoveryDelivery: mocks.sendDelivery,
}))
vi.mock('@/lib/subscriber-marketing/value-path-answer-page', () => ({
	getValuePathAnswerPages: mocks.getAnswerPages,
}))
vi.mock('@/lib/subscriber-marketing/value-path-email-executor', () => ({
	buildValuePathEmailPersonalization: mocks.buildPersonalization,
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@/lib/subscriber-marketing/drovr-email-delivery', () => ({
	readDrovrEmailDelivery: mocks.readDrovrDelivery,
}))

vi.mock('@/lib/skills-course/course-progress.server', () => ({
	readSkillsCourseProgress: mocks.readProgress,
}))

import { RetryAfterError } from 'inngest'

import {
	SKILLS_COURSE_RECOVERY_DELIVERY_RETRY_MS,
	SKILLS_COURSE_RECOVERY_DROVR_PENDING_RETRY_MS,
	SKILLS_COURSE_RECOVERY_IDENTITY_RETRY_MS,
	SKILLS_COURSE_RECOVERY_RETRIES,
	skillsCourseLessonOneRecovery,
} from './skills-course-lesson-one-recovery'

type TestEvent = {
	id: string
	name: 'skills-course/lesson-one-recovery.requested'
	data: {
		requestId: string
		recoveryKey: string
		requestedAt: string
		kitSubscriberId?: string
		contactId?: string
		source: 'authenticated-session' | 'signed-recovery-token'
	}
}

type TestHandler = (args: {
	event: TestEvent
	step: {
		run: (id: string, callback: () => Promise<unknown>) => Promise<any>
	}
}) => Promise<unknown>

const fn = skillsCourseLessonOneRecovery as unknown as {
	config: {
		idempotency: string
		retries: number
		concurrency: number
		onFailure: (args: {
			event: { data: { event: TestEvent } }
			error: Error
		}) => Promise<void>
	}
	handler: TestHandler
}

const event: TestEvent = {
	id: 'recovery-event-1',
	name: 'skills-course/lesson-one-recovery.requested',
	data: {
		requestId: 'request-safe-1',
		recoveryKey: 'opaque-recovery-key',
		requestedAt: '2026-08-20T12:00:00.000Z',
		kitSubscriberId: 'kit-private-41',
		source: 'authenticated-session',
	},
}

function canonicalIntent(args: {
	completedAt?: string | null
	metadataCompletedAt?: string
	status?: 'pending' | 'completed' | 'failed'
}) {
	return {
		status: args.status ?? 'completed',
		completedAt: args.completedAt,
		metadata: {
			valuePathSlug: 'ai-hero-skills-workflow',
			emailResourceId: 'ai-hero-skills-workflow.email-0',
			...(args.metadataCompletedAt
				? { completedAt: args.metadataCompletedAt }
				: {}),
		},
	}
}

type StoredEvent = [eventType: string, occurredAt: string]

/** ContactEvents by type, read live so a test can record one between runs. */
function serveContactEvents(events: StoredEvent[]) {
	mocks.findContactEventsByType.mockImplementation(
		async (_contactId: string, eventType: string) =>
			events
				.filter(([type]) => type === eventType)
				.map(([type, occurredAt]) => ({
					eventType: type,
					occurredAt,
					providerReference: 'value-path:ai-hero-skills-workflow',
				})),
	)
}

function createDurableStep() {
	const results = new Map<string, unknown>()
	return {
		results,
		step: {
			run: vi.fn(async (id: string, callback: () => Promise<unknown>) => {
				if (results.has(id)) return results.get(id)
				const result = await callback()
				results.set(id, result)
				return result
			}),
		},
	}
}

describe('skills course lesson-one recovery', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		process.env.AI_HERO_VALUE_PATH_TOKEN_SECRET = 'test-secret'
		process.env.NEXT_PUBLIC_URL = 'https://www.aihero.dev'
		process.env.POSTMARK_API_KEY = 'postmark-test-token'
		mocks.findProviderIdentity.mockResolvedValue({
			contactId: 'contact-private-41',
		})
		mocks.findContactById.mockResolvedValue({
			id: 'contact-private-41',
			email: 'learner@example.com',
			name: 'Learner',
		})
		mocks.findValuePathEmailSideEffectIntentsByContact.mockResolvedValue([
			canonicalIntent({ completedAt: '2026-08-20T10:00:00.000Z' }),
		])
		mocks.getAnswerPages.mockResolvedValue([])
		// A legacy contact by default: no drovr owner assignment.
		mocks.findContactEventsByType.mockResolvedValue([])
		mocks.buildPersonalization.mockReturnValue({
			passed: true,
			fields: {
				aih_value_path_answer_links_json: JSON.stringify([
					{ optionValue: 'personal', href: 'https://aih.test/personal' },
					{ optionValue: 'team', href: 'https://aih.test/team' },
					{ optionValue: 'unsure', href: 'https://aih.test/unsure' },
				]),
			},
		})
		mocks.readDelivery.mockResolvedValue({ found: false })
		mocks.readProgress.mockResolvedValue('not-finished')
		mocks.sendDelivery.mockResolvedValue({ messageId: 'message-1' })
		mocks.log.error.mockResolvedValue(undefined)
		mocks.log.info.mockResolvedValue(undefined)
		mocks.log.warn.mockResolvedValue(undefined)
	})

	it('deduplicates recovery by the opaque authorized identity key', () => {
		expect(fn.config).toMatchObject({
			idempotency: 'event.data.recoveryKey',
			retries: SKILLS_COURSE_RECOVERY_RETRIES,
			concurrency: 1,
		})
	})

	it('waits for Contact creation before the send step can run', async () => {
		mocks.findProviderIdentity.mockResolvedValueOnce(undefined)
		const { step } = createDurableStep()

		const firstAttempt = await fn
			.handler({ event, step })
			.catch((error) => error)
		expect(firstAttempt).toBeInstanceOf(RetryAfterError)
		if (!(firstAttempt instanceof RetryAfterError)) throw firstAttempt
		expect(firstAttempt.retryAfter).toBe(
			String(SKILLS_COURSE_RECOVERY_IDENTITY_RETRY_MS / 1000),
		)
		expect(mocks.sendDelivery).not.toHaveBeenCalled()

		await expect(fn.handler({ event, step })).resolves.toMatchObject({
			success: true,
		})
		expect(mocks.sendDelivery).toHaveBeenCalledTimes(1)
	})

	it('uses the canonical completion timestamp to prove post-click delivery', async () => {
		mocks.findValuePathEmailSideEffectIntentsByContact.mockResolvedValue([
			canonicalIntent({ completedAt: '2026-08-20T12:01:00.000Z' }),
		])
		const { step } = createDurableStep()

		await expect(fn.handler({ event, step })).resolves.toMatchObject({
			outcome: 'canonical-send-completed',
		})
		expect(mocks.sendDelivery).not.toHaveBeenCalled()
	})

	it('uses migration metadata completion time to prove post-click delivery', async () => {
		mocks.findValuePathEmailSideEffectIntentsByContact.mockResolvedValue([
			canonicalIntent({
				completedAt: null,
				metadataCompletedAt: '2026-08-20T12:01:00.000Z',
			}),
		])
		const { step } = createDurableStep()

		await expect(fn.handler({ event, step })).resolves.toMatchObject({
			outcome: 'canonical-send-completed',
		})
		expect(mocks.sendDelivery).not.toHaveBeenCalled()
	})

	it('does not claim post-click delivery when completion time is missing', async () => {
		mocks.findValuePathEmailSideEffectIntentsByContact.mockResolvedValue([
			canonicalIntent({ completedAt: null }),
		])
		const { step } = createDurableStep()

		const result = await fn.handler({ event, step }).catch((error) => error)
		expect(result).toBeInstanceOf(RetryAfterError)
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'skills.course.lesson_one_recovery_retrying',
			{
				requestId: 'request-safe-1',
				reason: 'canonical-completion-unproven',
			},
		)
		expect(mocks.sendDelivery).not.toHaveBeenCalled()
	})

	it('sends a recovery when canonical completion predates the click', async () => {
		const { step } = createDurableStep()

		await expect(fn.handler({ event, step })).resolves.toMatchObject({
			success: true,
		})
		expect(mocks.readDelivery).toHaveBeenCalledWith({
			correlationId: 'request-safe-1',
			postmarkToken: 'postmark-test-token',
		})
		expect(mocks.sendDelivery).toHaveBeenCalledTimes(1)
	})

	it.each([
		[
			'not-finished',
			'Your first AI Skills lesson, sent again',
			'send the next lesson in a few minutes',
		],
		[
			'finished',
			'Every AI Skills lesson, in one place',
			'Your course has already finished.',
		],
	])(
		'writes the mail for where they are: %s',
		async (progress, subject, line) => {
			mocks.readProgress.mockResolvedValue(progress)
			await fn.handler({ event, step: createDurableStep().step })
			expect(mocks.readProgress).toHaveBeenCalledWith('contact-private-41')
			expect(mocks.sendDelivery).toHaveBeenCalledTimes(1)
			expect(mocks.sendDelivery.mock.calls[0]?.[0]).toMatchObject({
				to: 'learner@example.com',
				subject,
				body: expect.stringContaining(line),
			})
		},
	)

	it('never sends to a contact stopped after the request was queued', async () => {
		mocks.findContactEventsByType.mockImplementation(
			async (_contactId: string, eventType: string) =>
				eventType === 'contact.unsubscribed'
					? [{ eventType, occurredAt: '2026-08-20T12:30:00.000Z' }]
					: [],
		)
		const { step } = createDurableStep()

		await expect(fn.handler({ event, step })).resolves.toMatchObject({
			success: true,
			outcome: 'contact-stopped',
		})
		expect(mocks.readDelivery).not.toHaveBeenCalled()
		expect(mocks.sendDelivery).not.toHaveBeenCalled()
	})

	it('re-reads stops before a retried send: an unsubscribe between attempts means no send', async () => {
		const events: StoredEvent[] = []
		serveContactEvents(events)
		mocks.sendDelivery.mockRejectedValueOnce(new Error('timeout'))
		const { step, results } = createDurableStep()

		const firstAttempt = await fn
			.handler({ event, step })
			.catch((error) => error)
		expect(firstAttempt).toBeInstanceOf(RetryAfterError)
		expect(
			results.get('wait-for-trusted-recovery-identity-and-canonical-send'),
		).toMatchObject({ sendRequired: true })

		events.push(['contact.unsubscribed', '2026-08-20T12:05:00.000Z'])
		await expect(fn.handler({ event, step })).resolves.toMatchObject({
			success: true,
			outcome: 'contact-stopped',
		})
		expect(mocks.sendDelivery).toHaveBeenCalledTimes(1)
		expect(results.get('send-lesson-one-recovery')).toEqual({
			delivered: false,
			outcome: 'contact-stopped',
		})
		expect(mocks.log.info).not.toHaveBeenCalledWith(
			'skills.course.lesson_one_resent',
			expect.anything(),
		)
	})

	it('never revives a course entered before a later unsubscribe and lift', async () => {
		serveContactEvents([
			['value-path.entered', '2026-08-18T09:00:00.000Z'],
			['contact.unsubscribed', '2026-08-19T09:00:00.000Z'],
			['contact.resubscribed', '2026-08-19T10:00:00.000Z'],
		])
		const { step } = createDurableStep()
		await expect(fn.handler({ event, step })).resolves.toMatchObject({
			outcome: 'contact-stopped',
		})
		expect(mocks.sendDelivery).not.toHaveBeenCalled()
	})

	it('sends after a double opt-in resubscribe recorded before the request', async () => {
		serveContactEvents([
			['contact.unsubscribed', '2026-08-19T09:00:00.000Z'],
			['contact.resubscribed', '2026-08-19T10:00:00.000Z'],
		])
		const { step } = createDurableStep()

		await expect(fn.handler({ event, step })).resolves.toEqual({
			success: true,
			requestId: 'request-safe-1',
		})
		expect(mocks.sendDelivery).toHaveBeenCalledTimes(1)
	})

	it.each([
		[
			'unsubscribed before the request, double opt-in resubscribe after it',
			'2026-08-19T09:00:00.000Z',
			'2026-08-20T12:20:00.000Z',
		],
		[
			'unsubscribed and resubscribed after the request, before its first run',
			'2026-08-20T12:10:00.000Z',
			'2026-08-20T12:20:00.000Z',
		],
	])(
		'never lets a lift after the request revive it: %s',
		async (_case, unsubscribedAt, resubscribedAt) => {
			serveContactEvents([
				['contact.unsubscribed', unsubscribedAt],
				['contact.resubscribed', resubscribedAt],
			])
			const { step } = createDurableStep()

			await expect(fn.handler({ event, step })).resolves.toMatchObject({
				success: true,
				outcome: 'contact-stopped',
			})
			expect(mocks.sendDelivery).not.toHaveBeenCalled()
		},
	)

	it('keeps the stop when the resubscribe did not come through double opt-in', async () => {
		// Kit's subscriber.activated is recorded as contact.confirmed: a Kit-side
		// reactivation, not a fresh double opt-in, so it lifts nothing.
		serveContactEvents([
			['contact.unsubscribed', '2026-08-19T09:00:00.000Z'],
			['contact.confirmed', '2026-08-19T10:00:00.000Z'],
		])
		const { step } = createDurableStep()

		await expect(fn.handler({ event, step })).resolves.toMatchObject({
			success: true,
			outcome: 'contact-stopped',
		})
		expect(mocks.sendDelivery).not.toHaveBeenCalled()
	})

	it('reads provider correlation before replaying ambiguous acceptance', async () => {
		mocks.sendDelivery.mockRejectedValueOnce(
			new Error('timeout learner@example.com contact-private-41'),
		)
		mocks.readDelivery
			.mockResolvedValueOnce({ found: false })
			.mockResolvedValueOnce({ found: true, messageId: 'message-accepted' })
		const { step, results } = createDurableStep()

		const firstAttempt = await fn
			.handler({ event, step })
			.catch((error) => error)
		expect(firstAttempt).toBeInstanceOf(RetryAfterError)
		if (!(firstAttempt instanceof RetryAfterError)) throw firstAttempt
		expect(firstAttempt.retryAfter).toBe(
			String(SKILLS_COURSE_RECOVERY_DELIVERY_RETRY_MS / 1000),
		)

		await expect(fn.handler({ event, step })).resolves.toMatchObject({
			success: true,
		})
		expect(mocks.readDelivery).toHaveBeenCalledTimes(2)
		expect(mocks.sendDelivery).toHaveBeenCalledTimes(1)
		expect(results.get('send-lesson-one-recovery')).toMatchObject({
			via: 'readback',
			providerCorrelationId: 'request-safe-1',
			messageId: 'message-accepted',
		})

		await fn.handler({ event, step })
		expect(mocks.sendDelivery).toHaveBeenCalledTimes(1)
	})

	it('does not send when provider readback fails', async () => {
		mocks.readDelivery.mockRejectedValue(
			new Error('readback failed learner@example.com'),
		)
		const { step } = createDurableStep()

		const result = await fn.handler({ event, step }).catch((error) => error)
		expect(result).toBeInstanceOf(RetryAfterError)
		expect(mocks.sendDelivery).not.toHaveBeenCalled()
	})

	it('logs only the random request reference on retry and terminal failure', async () => {
		mocks.findProviderIdentity.mockResolvedValue(undefined)
		const { step } = createDurableStep()

		await fn.handler({ event, step }).catch(() => undefined)
		await fn.config.onFailure({
			event: { data: { event } },
			error: new Error('learner@example.com kit-private-41 contact-private-41'),
		})

		const logs = JSON.stringify([
			...mocks.log.warn.mock.calls,
			...mocks.log.error.mock.calls,
		])
		expect(logs).toContain('request-safe-1')
		expect(logs).not.toContain('learner@example.com')
		expect(logs).not.toContain('kit-private-41')
		expect(logs).not.toContain('contact-private-41')
	})

	it('never enrolls a Kit sequence while sending the transactional recovery', async () => {
		const { step } = createDurableStep()

		await fn.handler({ event, step })

		expect(mocks.sendDelivery).toHaveBeenCalledWith(
			expect.objectContaining({
				correlationId: 'request-safe-1',
				to: 'learner@example.com',
			}),
		)
	})

	describe('a drovr-owned contact: verify-or-wait on drovr get_email_delivery (drovr #412)', () => {
		const drovrOwned = () =>
			mocks.findContactEventsByType.mockImplementation(
				async (_contactId: string, eventType: string) =>
					eventType === 'journey.owner.assigned'
						? [
								{
									providerEventId:
										'drovr-owner:contact-private-41:value-path-skills-course',
								},
							]
						: [],
			)
		const delivery = (status: string, extra: Record<string, unknown> = {}) =>
			mocks.readDrovrDelivery.mockResolvedValue({
				ok: true,
				delivery: {
					status,
					route: 'postshiba',
					deliveredAt: null,
					provider: null,
					...extra,
				},
			})

		it('sends a completed local copy despite a later confirmation request alone', async () => {
			serveContactEvents([
				['skills-newsletter.doi-requested', '2026-08-20T11:00:00Z'],
			])
			delivery('not-started')
			const { step } = createDurableStep()
			await fn.handler({ event, step })
			expect(mocks.readDrovrDelivery).toHaveBeenCalledOnce()
			expect(mocks.sendDelivery).toHaveBeenCalledOnce()
		})

		it.each(['actor', 'drovr-intent', 'failed', 'missing'])(
			'does not fall back from not-started with %s evidence',
			async (evidence) => {
				serveContactEvents([
					['skills-newsletter.doi-requested', '2026-08-20T11:00:00Z'],
				])
				delivery('not-started')
				const intent = canonicalIntent({ completedAt: '2026-08-20T10:00:00Z' })
				if (evidence === 'drovr-intent')
					Object.assign(intent.metadata, { drovr: { tenantId: 'test' } })
				if (evidence === 'failed') Object.assign(intent, { status: 'failed' })
				mocks.findValuePathEmailSideEffectIntentsByContact.mockResolvedValue(
					evidence === 'missing' ? [] : [intent],
				)
				const { step } = createDurableStep()
				const data = { ...event.data, drovrCourse: evidence === 'actor' }
				await expect(
					fn.handler({ event: { ...event, data }, step }),
				).rejects.toBeInstanceOf(RetryAfterError)
				expect(mocks.sendDelivery).not.toHaveBeenCalled()
			},
		)

		it('waits for a course observed in drovr without an owner event', async () => {
			delivery('pending')
			const { step } = createDurableStep()
			const data = {
				...event.data,
				contactId: 'local',
				kitSubscriberId: undefined,
				drovrCourse: true,
			}
			await expect(
				fn.handler({ event: { ...event, data }, step }),
			).rejects.toThrow()
			expect(mocks.readDrovrDelivery).toHaveBeenCalledOnce()
			expect(mocks.sendDelivery).not.toHaveBeenCalled()
		})

		it('checks contact-only requests without a Kit lookup and waits for drovr', async () => {
			drovrOwned()
			delivery('not-started')
			const { step } = createDurableStep()
			const data = {
				...event.data,
				contactId: 'contact-private-41',
				kitSubscriberId: undefined,
			}
			await expect(
				fn.handler({ event: { ...event, data }, step }),
			).rejects.toThrow()
			expect(mocks.findProviderIdentity).not.toHaveBeenCalled()
			expect(mocks.readDrovrDelivery).toHaveBeenCalledOnce()
			expect(mocks.sendDelivery).not.toHaveBeenCalled()
		})

		it('is satisfied, with no send, once drovr delivered lesson one (even before the request)', async () => {
			// cabzpvlx: PostShiba delivered at 15:07:42Z, the automatic
			// recovery was requested at 15:07:49Z. No ai-hero intent exists.
			drovrOwned()
			delivery('delivered', {
				deliveredAt: '2026-08-20T11:59:53.000Z',
				provider: 'postshiba',
			})
			mocks.findValuePathEmailSideEffectIntentsByContact.mockResolvedValue([])
			const { step } = createDurableStep()
			await expect(fn.handler({ event, step })).resolves.toEqual({
				success: true,
				requestId: 'request-safe-1',
				outcome: 'drovr-delivered',
			})
			expect(mocks.readDrovrDelivery).toHaveBeenCalledWith(
				expect.objectContaining({
					contactId: 'contact-private-41',
					email: 'ai-hero-skills-workflow.email-0',
				}),
			)
			expect(mocks.sendDelivery).not.toHaveBeenCalled()
			expect(mocks.readDelivery).not.toHaveBeenCalled()
		})

		it.each([
			["a Kit-pinned contact's old email-0", { route: 'kit', provider: null }],
			['an unpinned legacy receipt', { route: null, provider: null }],
		])('treats delivered as done on any route: %s', async (_label, shape) => {
			// drovr step 101's live checks (the hawk, 2026-09-27): `delivered`
			// comes back whenever a completion receipt exists, whatever the
			// route or provider.
			drovrOwned()
			delivery('delivered', {
				deliveredAt: '2026-08-20T11:00:00.000Z',
				...shape,
			})
			const { step } = createDurableStep()
			await expect(fn.handler({ event, step })).resolves.toMatchObject({
				outcome: 'drovr-delivered',
			})
			expect(mocks.sendDelivery).not.toHaveBeenCalled()
		})

		it.each([
			['pending', 'drovr-send-pending'],
			['not-started', 'drovr-send-not-started'],
		])(
			'waits (polls again later) while drovr answers %s, and never sends',
			async (status, reason) => {
				drovrOwned()
				delivery(status)
				const { step } = createDurableStep()
				const attempt = await fn.handler({ event, step }).catch((e) => e)
				expect(attempt).toBeInstanceOf(RetryAfterError)
				expect(mocks.log.warn).toHaveBeenCalledWith(
					'skills.course.lesson_one_recovery_retrying',
					{ requestId: 'request-safe-1', reason },
				)
				expect(mocks.sendDelivery).not.toHaveBeenCalled()
			},
		)

		it.each([
			['pending', 30 * 60],
			['not-started', 5 * 60],
		])(
			'waits for confirmation lag only when drovr answers pending (%s retries after %ss)',
			async (status, seconds) => {
				drovrOwned()
				delivery(status)
				const { step } = createDurableStep()
				const attempt = await fn.handler({ event, step }).catch((e) => e)
				expect(attempt).toBeInstanceOf(RetryAfterError)
				if (!(attempt instanceof RetryAfterError)) throw attempt
				expect(attempt.retryAfter).toBe(String(seconds))
			},
		)

		it('gives drovr pending a 6-hour budget without raising retries', () => {
			expect(SKILLS_COURSE_RECOVERY_RETRIES).toBe(12)
			expect(SKILLS_COURSE_RECOVERY_DROVR_PENDING_RETRY_MS).toBe(30 * 60 * 1000)
			expect(
				SKILLS_COURSE_RECOVERY_RETRIES *
					SKILLS_COURSE_RECOVERY_DROVR_PENDING_RETRY_MS,
			).toBe(6 * 60 * 60 * 1000)
		})

		it('retries the read when drovr is unreadable, never falling back to a send', async () => {
			drovrOwned()
			mocks.readDrovrDelivery.mockResolvedValue({
				ok: false,
				reason: 'drovr answered 503',
			})
			// Even though ai-hero's own intent would call for a resend.
			const { step } = createDurableStep()
			const attempt = await fn.handler({ event, step }).catch((e) => e)
			expect(attempt).toBeInstanceOf(RetryAfterError)
			expect(mocks.log.warn).toHaveBeenCalledWith(
				'skills.course.lesson_one_recovery_retrying',
				{ requestId: 'request-safe-1', reason: 'drovr-delivery-unreadable' },
			)
			expect(mocks.sendDelivery).not.toHaveBeenCalled()
		})

		it('keeps the existing path when drovr routes the contact to Kit (not-routed)', async () => {
			drovrOwned()
			delivery('not-routed', { route: 'kit' })
			const { step } = createDurableStep()
			// ai-hero's canonical email-0 completed before the click: resend.
			await expect(fn.handler({ event, step })).resolves.toMatchObject({
				success: true,
			})
			expect(mocks.sendDelivery).toHaveBeenCalledTimes(1)
		})

		it('never reads drovr for a legacy contact drovr does not own', async () => {
			const { step } = createDurableStep()
			await fn.handler({ event, step })
			expect(mocks.readDrovrDelivery).not.toHaveBeenCalled()
			expect(mocks.sendDelivery).toHaveBeenCalledTimes(1)
		})
	})
})
