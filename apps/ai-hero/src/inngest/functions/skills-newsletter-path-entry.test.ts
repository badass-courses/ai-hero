import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	enterOwnedSkillsSubscriber: vi.fn(),
	readOwnedEvidence: vi.fn(),
	readLocalStopEvents: vi.fn(),
	requestDoi: vi.fn(),
	mirrorForm: vi.fn(),
	enterSkillsNewsletterSubscriber: vi.fn(),
	ensureShadowNewsletterOwnershipAssignment: vi.fn(),
	shadowObserveSignup: vi.fn(),
	readActiveGateDRuntimeAllowlist: vi.fn(),
	subscribeToKitListWithoutFields: vi.fn(),
	log: {
		info: vi.fn(),
		warn: vi.fn(),
	},
}))

vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/lib/subscriber-marketing/drovr-doi-signup.server', () => ({
	requestDrovrDoiSignup: mocks.requestDoi,
}))
vi.mock(
	'@/lib/subscriber-marketing/owned-skills-list-state',
	async (original) => {
		const actual =
			await original<
				typeof import('@/lib/subscriber-marketing/owned-skills-list-state')
			>()
		return {
			...actual,
			readOwnedSkillsAdmission: async (contactId: string) => {
				const evidence = await mocks.readOwnedEvidence()
				return evidence.fetch
					? actual.readOwnedSkillsAdmission(contactId, evidence)
					: actual.ownedSkillsAdmission(evidence.list)
			},
		}
	},
)
vi.mock(
	'@/lib/subscriber-marketing/owned-skills-enrolment',
	async (original) => ({
		...(await original<
			typeof import('@/lib/subscriber-marketing/owned-skills-enrolment')
		>()),
		enterOwnedSkillsSubscriber: mocks.enterOwnedSkillsSubscriber,
	}),
)

vi.mock('@/coursebuilder/email-list-provider', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('@/coursebuilder/email-list-provider')>()
	return {
		...actual,
		emailListProvider: { subscribeToList: mocks.mirrorForm },
		subscribeToKitListWithoutFields: mocks.subscribeToKitListWithoutFields,
	}
})

vi.mock('@/inngest/events/skills-newsletter', () => ({
	SKILLS_NEWSLETTER_SUBSCRIBED_EVENT: 'skills-newsletter/subscribed',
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
		findCurrentContactState() {
			return { lifecycle: 'new' }
		}
		findValuePathEmailSideEffectIntentsByContact() {
			return []
		}
		findContactEventsByType(...args: unknown[]) {
			return mocks.readLocalStopEvents(...args)
		}
		findProviderIdentity() {
			return { id: 'identity_1', contactId: 'contact_1' }
		}
		createContactEvent(input: unknown) {
			return input
		}
	},
}))

vi.mock('@/lib/subscriber-marketing/email-course-shadow-runtime', () => ({
	createEmailCourseShadowRuntime: () => ({
		observeSignup: mocks.shadowObserveSignup,
	}),
}))

vi.mock('@/lib/subscriber-marketing/skills-newsletter-path-entry', () => ({
	ensureShadowNewsletterOwnershipAssignment:
		mocks.ensureShadowNewsletterOwnershipAssignment,
	enterSkillsNewsletterSubscriber: mocks.enterSkillsNewsletterSubscriber,
	SHADOW_NEWSLETTER_BACKFILL_KIT_TAG: '22309615',
	SHADOW_NEWSLETTER_KIT_SEQUENCE: '2625552',
}))

vi.mock('@/lib/subscriber-marketing/value-path-gate-d-allowlist', () => ({
	readActiveGateDRuntimeAllowlist: mocks.readActiveGateDRuntimeAllowlist,
}))

vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@/server/redis-client', () => ({ redis: {} }))

import { KitSubscribeError } from '@/coursebuilder/email-list-provider'
import { KIT_RATE_LIMIT_DELAY_MS } from '@/coursebuilder/kit-write-retry'

import { ConvertKitApiError } from '@coursebuilder/core/providers/convertkit'
import { NonRetriableError, RetryAfterError } from 'inngest'

import {
	PAUSED_SEQUENCE_MAX_PROVIDER_CALLS,
	SKILLS_NEWSLETTER_PATH_RETRIES,
	skillsNewsletterPathEntry,
} from './skills-newsletter-path-entry'

type TestEvent = {
	id: string
	data: {
		kitSubscriberId?: string
		contactId?: string
		email: string
		name: string
		formId: number
		source: string
		subscribedAt: string
	}
}

type TestHandler = (args: {
	event: TestEvent
	attempt: number
	maxAttempts: number
	step: {
		run: (id: string, callback: () => Promise<unknown>) => Promise<any>
	}
}) => Promise<unknown>

const fn = skillsNewsletterPathEntry as unknown as {
	config: {
		retries: number
		concurrency: number
		throttle: { limit: number; period: string }
	}
	handler: TestHandler
}
const handler = fn.handler

const event: TestEvent = {
	id: 'event_1',
	data: {
		kitSubscriberId: 'kit_1',
		email: 'learner@example.com',
		name: 'Learner',
		formId: 9376133,
		source: 'test',
		subscribedAt: '2026-08-07T12:00:00.000Z',
	},
}

class DurableStepCompleted extends Error {}

function createDurableStep({
	yieldAfterSuccess = new Set<string>(),
}: {
	yieldAfterSuccess?: Set<string>
} = {}) {
	const results = new Map<string, unknown>()
	return {
		results,
		step: {
			sleep: vi.fn(),
			invoke: vi
				.fn()
				.mockResolvedValue({ status: 'sent', accepted: 1, rejected: 0 }),
			run: vi.fn(async (id: string, callback: () => Promise<unknown>) => {
				if (results.has(id)) return results.get(id)
				const result = await callback()
				results.set(id, result)
				if (yieldAfterSuccess.has(id)) throw new DurableStepCompleted()
				return result
			}),
		},
	}
}

function convertKitError(
	status: number,
	responseHeaders: Record<string, string> = {},
) {
	return new ConvertKitApiError({
		message: `Kit request failed with ${status}`,
		status,
		statusText: 'Error',
		bodySnippet: '',
		responseHeaders,
	})
}

async function runAttempt(
	step: ReturnType<typeof createDurableStep>['step'],
	attempt: number,
) {
	return handler({
		event,
		step,
		attempt,
		maxAttempts: SKILLS_NEWSLETTER_PATH_RETRIES + 1,
	})
}

describe('skills newsletter path entry', () => {
	beforeEach(() => {
		mocks.readLocalStopEvents.mockResolvedValue([])
		mocks.readOwnedEvidence.mockResolvedValue({
			list: { contactId: 'owned-1', state: 'confirmed', forms: [], stops: [] },
		})
		vi.clearAllMocks()
		mocks.readActiveGateDRuntimeAllowlist.mockResolvedValue({
			passed: true,
			allowlist: { authorizationMode: 'rolling-public-enrollment' },
			reviewReasons: [],
		})
		mocks.ensureShadowNewsletterOwnershipAssignment.mockResolvedValue({
			id: 'newsletter-owner-1',
		})
		mocks.enterSkillsNewsletterSubscriber.mockResolvedValue({
			status: 'planned',
			contactId: 'contact_1',
			captureEventId: 'capture_1',
			entry: {
				counts: {
					planned: 1,
					blocked: 0,
					idempotentNoop: 0,
				},
				results: [],
			},
		})
		mocks.subscribeToKitListWithoutFields.mockResolvedValue({})
		vi.spyOn(Math, 'random').mockReturnValue(0)
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.unstubAllEnvs()
	})

	it('owned event enters drovr with Kit unreachable, even after admission flag rollback', async () => {
		vi.stubEnv('AIH_ENROLMENT_OFF_KIT_ENABLED', 'false')
		vi.stubEnv('AIH_KIT_MIRROR_WRITES_ENABLED', 'false')
		mocks.mirrorForm.mockRejectedValue(new Error('Kit unreachable'))
		mocks.readOwnedEvidence.mockResolvedValue({
			list: {
				contactId: 'owned-1',
				state: 'confirmed',
				stops: [],
				forms: [{ formId: 'skills-newsletter', state: 'confirmed' }],
			},
		})
		mocks.enterOwnedSkillsSubscriber.mockResolvedValue({
			status: 'drovr-owned',
			contactId: 'owned-1',
		})
		const { step } = createDurableStep()
		const result = await handler({
			event: {
				...event,
				data: {
					...event.data,
					kitSubscriberId: undefined,
					contactId: 'owned-1',
				},
			},
			step,
			attempt: 0,
			maxAttempts: 7,
		})
		expect(result).toMatchObject({ status: 'drovr-owned' })
		expect(mocks.enterOwnedSkillsSubscriber).toHaveBeenCalledOnce()
		expect(mocks.enterSkillsNewsletterSubscriber).not.toHaveBeenCalled()
		expect(
			mocks.ensureShadowNewsletterOwnershipAssignment,
		).not.toHaveBeenCalled()
		expect(mocks.mirrorForm).not.toHaveBeenCalled()
		expect(mocks.subscribeToKitListWithoutFields).not.toHaveBeenCalled()
		expect(step.invoke).not.toHaveBeenCalled()
		expect(step.run.mock.calls.map(([id]) => id)).toEqual([
			'check-skills-address',
		])
	})

	it.each([
		['unsubscribed', 'all', 'blocked', 1],
		['bounced', 'all', 'blocked', 0],
		['complained', 'all', 'blocked', 0],
		['unsubscribed', 'course:other', 'drovr-owned', 0],
		[null, null, 'drovr-owned', 0],
	] as const)(
		'checks an older contact’s %s stop (%s) only visible after profile acceptance',
		async (reason, scope, status, requests) => {
			vi.stubEnv('AIH_KIT_MIRROR_WRITES_ENABLED', 'false')
			const contactId = 'new-contact'
			const { step } = createDurableStep()
			let visible = false
			const fetch = vi.fn(async () => {
				const stopped = visible && scope === 'all'
				return Response.json({
					tenantId: 'org-aihero',
					scope: 'all',
					kitSubscriberId: null,
					forms: [],
					contactId,
					state: stopped ? 'stopped' : visible ? 'confirmed' : 'unknown',
					unknownReason: visible ? null : 'no-consent-evidence',
					stops:
						visible && reason
							? [{ reason, scope, createdAt: event.data.subscribedAt }]
							: [],
				})
			})
			mocks.readOwnedEvidence.mockResolvedValue({
				baseUrl: 'https://drovr.example.test',
				apiKey: 'synthetic',
				fetch,
			})
			const { runContactProfileSync } =
				await import('@/lib/subscriber-marketing/drovr-contact-profile-sync')
			step.invoke.mockImplementation(async (id, { data }) =>
				step.run(id, () =>
					runContactProfileSync({
						event: { data },
						step: { run: async (_, fn) => fn(), sendEvent: vi.fn() },
						env: { AIH_DROVR_PROFILE_SYNC: 'true' },
						onSendingJourney: async () => false,
						ownedPath: async () => undefined,
						readSnapshot: async () => ({
							occurredAt: event.data.subscribedAt,
							profile: { email: event.data.email, firstName: null, holds: [] },
							links: [],
							offers: [],
						}),
						versionFor: async () => ({
							profileVersion: 1,
							since: event.data.subscribedAt,
							acknowledged: false,
							acknowledgedAt: null,
						}),
						deliver: async ([profile]) => {
							visible =
								profile?.type === 'contact.profile.updated' &&
								profile.contactId === contactId &&
								profile.payload !== undefined &&
								'email' in profile.payload &&
								profile.payload.email === event.data.email
							return { accepted: visible ? 1 : 0, rejected: visible ? 0 : 1 }
						},
						birth: vi.fn(),
						acknowledge: vi.fn(),
					}),
				),
			)
			mocks.enterOwnedSkillsSubscriber.mockResolvedValue({
				status: 'drovr-owned',
				contactId,
			})
			const args = {
				event: {
					...event,
					data: { ...event.data, contactId, kitSubscriberId: undefined },
				},
				step,
				attempt: 0,
				maxAttempts: 7,
			}
			expect(await handler(args)).toMatchObject({ status })
			expect(await handler(args)).toMatchObject({ status })
			expect(fetch).toHaveBeenCalledTimes(2)
			expect(mocks.enterOwnedSkillsSubscriber).toHaveBeenCalledTimes(
				status === 'blocked' ? 0 : 1,
			)
			expect(mocks.requestDoi).toHaveBeenCalledTimes(requests)
			if (requests)
				expect(mocks.requestDoi).toHaveBeenCalledWith(
					expect.objectContaining({
						submission: {
							id: `skills-${event.id}`,
							occurredAt: event.data.subscribedAt,
						},
					}),
				)
		},
	)

	it('holds an address block that appears after the first post-push read', async () => {
		const { step, results } = createDurableStep()
		// A waiting run from the previous version cannot decide the new step.
		results.set('enter-owned-skills-course', { status: 'needs-profile' })
		const pending = {
			list: { state: 'unknown', unknownReason: 'no-consent-evidence', stops: [] },
		}
		mocks.readOwnedEvidence
			.mockResolvedValueOnce(pending)
			.mockResolvedValueOnce(pending)
			.mockResolvedValueOnce({ list: { state: 'stopped', stops: [] } })
		expect(
			await handler({
				event: { ...event, data: { ...event.data, contactId: 'new-contact' } },
				step,
				attempt: 0,
				maxAttempts: 7,
			}),
		).toMatchObject({ status: 'blocked', reason: 'contact-stopped' })
		expect(step.sleep).toHaveBeenCalledOnce()
		expect(mocks.requestDoi).not.toHaveBeenCalled()
		expect(mocks.enterOwnedSkillsSubscriber).not.toHaveBeenCalled()
	})

	it.each(['unknown', 'unconfirmed'])(
		'waits for %s to settle, then requests confirmation once',
		async (state) => {
			const { step } = createDurableStep()
			mocks.readOwnedEvidence.mockResolvedValue({
				list: {
					state,
					unknownReason: state === 'unknown' ? 'no-consent-evidence' : null,
					stops: [],
				},
			})
			const args = {
				event: { ...event, data: { ...event.data, contactId: 'new-contact' } },
				step,
				attempt: 0,
				maxAttempts: 7,
			}
			expect(await handler(args)).toMatchObject({ reason: 'address-unproven' })
			expect(step.sleep.mock.calls.map(([, delay]) => delay)).toEqual([
				'3s',
				'15s',
				'60s',
			])
			expect(mocks.readOwnedEvidence).toHaveBeenCalledTimes(5)
			expect(mocks.log.info).toHaveBeenCalledWith(
				'skills.owned-enrolment.result',
				expect.objectContaining({ reason: 'address-unproven' }),
			)
			await handler(args)
			expect(mocks.enterOwnedSkillsSubscriber).not.toHaveBeenCalled()
			expect(mocks.requestDoi).toHaveBeenCalledOnce()
		},
	)

	it('admits on the 15s read after a timed-out push becomes visible', async () => {
		vi.stubEnv('AIH_KIT_MIRROR_WRITES_ENABLED', 'false')
		const { step } = createDurableStep()
		step.invoke.mockRejectedValue(new Error('timeout'))
		const pending = {
			list: { state: 'unknown', unknownReason: 'no-consent-evidence', stops: [] },
		}
		mocks.readOwnedEvidence
			.mockResolvedValueOnce(pending)
			.mockResolvedValueOnce(pending)
			.mockResolvedValueOnce(pending)
		mocks.enterOwnedSkillsSubscriber.mockResolvedValue({
			status: 'drovr-owned',
			contactId: 'owned-1',
		})
		expect(
			await handler({
				event: { ...event, data: { ...event.data, contactId: 'owned-1' } },
				step,
				attempt: 0,
				maxAttempts: 7,
			}),
		).toMatchObject({ status: 'drovr-owned' })
		expect(step.sleep.mock.calls.map(([, delay]) => delay)).toEqual([
			'3s',
			'15s',
		])
		expect(mocks.enterOwnedSkillsSubscriber).toHaveBeenCalledOnce()
		expect(mocks.requestDoi).not.toHaveBeenCalled()
	})

	it.each([
		['timeout', 'invoke-failed'],
		['refused', 'refused'],
		['outboxed', 'sent'],
	])(
		'reads stops after a %s push and retries unavailable reads',
		async (failure, profilePush) => {
			const { step } = createDurableStep()
			if (failure === 'timeout')
				step.invoke.mockRejectedValue(new Error('timeout'))
			else
				step.invoke.mockResolvedValue(
					failure === 'refused'
						? { status: 'skipped', reason: 'drovr-rejected' }
						: { status: 'sent', accepted: 0, rejected: 0 },
				)
			mocks.readOwnedEvidence
				.mockResolvedValueOnce({
					list: {
						state: 'unknown',
						unknownReason: 'no-consent-evidence',
						stops: [],
					},
				})
				.mockResolvedValueOnce({ list: null })
				.mockResolvedValue({ list: { state: 'unconfirmed', stops: [] } })
			const args = {
				event: { ...event, data: { ...event.data, contactId: 'new-contact' } },
				step,
				attempt: 0,
				maxAttempts: 7,
			}
			await expect(handler(args)).rejects.toThrow('stop read unavailable')
			expect(mocks.requestDoi).not.toHaveBeenCalled()
			expect(await handler(args)).toMatchObject({ reason: 'address-unproven' })
			expect(step.sleep.mock.calls.map(([, delay]) => delay)).toEqual([
				'3s',
				'15s',
				'60s',
			])
			expect(mocks.log.info).toHaveBeenCalledWith(
				'skills.owned-enrolment.result',
				expect.objectContaining({
					reason: 'address-unproven',
					profilePush,
				}),
			)
			await handler(args)
			expect(mocks.enterOwnedSkillsSubscriber).not.toHaveBeenCalled()
			expect(mocks.requestDoi).toHaveBeenCalledOnce()
		},
	)

	it('an unreachable optional Kit form mirror cannot undo owned access', async () => {
		vi.stubEnv('AIH_KIT_MIRROR_WRITES_ENABLED', 'true')
		mocks.mirrorForm.mockRejectedValueOnce(new Error('Kit unreachable'))
		mocks.readOwnedEvidence.mockResolvedValue({
			list: {
				contactId: 'owned-1',
				state: 'confirmed',
				stops: [],
				forms: [{ formId: 'skills-newsletter', state: 'confirmed' }],
			},
		})
		mocks.enterOwnedSkillsSubscriber.mockResolvedValue({
			status: 'drovr-owned',
			contactId: 'owned-1',
		})
		const { step } = createDurableStep()
		expect(
			await handler({
				event: {
					...event,
					data: {
						...event.data,
						kitSubscriberId: undefined,
						contactId: 'owned-1',
					},
				},
				step,
				attempt: 0,
				maxAttempts: 7,
			}),
		).toMatchObject({ status: 'drovr-owned' })
		expect(mocks.mirrorForm).toHaveBeenCalledWith(
			expect.objectContaining({ listId: 9376133, listType: 'form' }),
		)
		expect(mocks.enterSkillsNewsletterSubscriber).not.toHaveBeenCalled()
		expect(
			mocks.ensureShadowNewsletterOwnershipAssignment,
		).not.toHaveBeenCalled()
	})

	it.each(['contact.unsubscribed', 'contact.bounced', 'contact.complained'])(
		'an allowed remote read cannot mirror over local %s',
		async (eventType) => {
			vi.stubEnv('AIH_KIT_MIRROR_WRITES_ENABLED', 'true')
			mocks.enterOwnedSkillsSubscriber.mockResolvedValue({
				status: 'drovr-owned',
				contactId: 'owned-1',
			})
			mocks.readLocalStopEvents.mockImplementation(async (_id, type) =>
				type === eventType
					? [{ eventType, occurredAt: '2026-11-01T05:00:00Z' }]
					: [],
			)
			const { step } = createDurableStep()
			expect(
				await handler({
					event: { ...event, data: { ...event.data, contactId: 'owned-1' } },
					step,
					attempt: 0,
					maxAttempts: 7,
				}),
			).toMatchObject({ status: 'drovr-owned' })
			expect(mocks.mirrorForm).not.toHaveBeenCalled()
		},
	)

	it('a local stop read failure skips the optional mirror without failing owned entry', async () => {
		vi.stubEnv('AIH_KIT_MIRROR_WRITES_ENABLED', 'true')
		mocks.enterOwnedSkillsSubscriber.mockResolvedValue({
			status: 'drovr-owned',
			contactId: 'owned-1',
		})
		mocks.readLocalStopEvents.mockRejectedValue(
			new Error('local read unavailable'),
		)
		const { step } = createDurableStep()
		expect(
			await handler({
				event: { ...event, data: { ...event.data, contactId: 'owned-1' } },
				step,
				attempt: 0,
				maxAttempts: 7,
			}),
		).toMatchObject({ status: 'drovr-owned' })
		expect(mocks.mirrorForm).not.toHaveBeenCalled()
	})

	it('a newer stop suppresses the optional mirror even when owned entry was already cached', async () => {
		vi.stubEnv('AIH_KIT_MIRROR_WRITES_ENABLED', 'true')
		mocks.readOwnedEvidence.mockResolvedValueOnce({
			list: { contactId: 'owned-1', state: 'confirmed', forms: [], stops: [] },
		})
		mocks.enterOwnedSkillsSubscriber.mockResolvedValue({
			status: 'drovr-owned',
			contactId: 'owned-1',
		})
		const { step } = createDurableStep({
			yieldAfterSuccess: new Set(['check-skills-address']),
		})
		const args = {
			event: { ...event, data: { ...event.data, contactId: 'owned-1' } },
			step,
			attempt: 0,
			maxAttempts: 7,
		}
		await expect(handler(args)).rejects.toBeInstanceOf(DurableStepCompleted)
		mocks.readOwnedEvidence.mockResolvedValueOnce({
			list: { contactId: 'owned-1', state: 'stopped', forms: [], stops: [] },
		})
		expect(await handler(args)).toMatchObject({ status: 'drovr-owned' })
		expect(mocks.mirrorForm).not.toHaveBeenCalled()
		expect(mocks.enterOwnedSkillsSubscriber).toHaveBeenCalledOnce()
	})

	it('rechecks stops before capture and birth and routes a new stop to DOI', async () => {
		mocks.readOwnedEvidence.mockResolvedValue({
			list: {
				contactId: 'owned-1',
				state: 'confirmed',
				stops: [
					{ scope: 'course:value-path-skills-course', reason: 'unsubscribed' },
				],
				forms: [],
			},
		})
		const { step } = createDurableStep()
		expect(
			await handler({
				event: { ...event, data: { ...event.data, contactId: 'owned-1' } },
				step,
				attempt: 0,
				maxAttempts: 7,
			}),
		).toMatchObject({
			status: 'blocked',
			reason: 'skills-resubscribe-required',
		})
		expect(mocks.enterOwnedSkillsSubscriber).not.toHaveBeenCalled()
		expect(mocks.mirrorForm).not.toHaveBeenCalled()
	})

	it('an unavailable stop read retries the durable request: no enrolment and no DOI until the read succeeds', async () => {
		vi.stubEnv('AIH_KIT_MIRROR_WRITES_ENABLED', 'false')
		mocks.readOwnedEvidence.mockResolvedValueOnce({ list: null })
		mocks.enterOwnedSkillsSubscriber.mockResolvedValue({
			status: 'drovr-owned',
			contactId: 'owned-1',
		})
		const { step } = createDurableStep()
		const args = {
			event: {
				...event,
				data: {
					...event.data,
					kitSubscriberId: undefined,
					contactId: 'owned-1',
				},
			},
			step,
			attempt: 0,
			maxAttempts: 7,
		}
		await expect(handler(args)).rejects.toThrow('stop read unavailable')
		expect(mocks.enterOwnedSkillsSubscriber).not.toHaveBeenCalled()
		expect(mocks.requestDoi).not.toHaveBeenCalled()
		expect(mocks.mirrorForm).not.toHaveBeenCalled()
		mocks.readOwnedEvidence.mockResolvedValueOnce({
			list: {
				contactId: 'owned-1',
				state: 'unknown',
				unknownReason: 'no-consent-evidence',
				stops: [],
				forms: [],
			},
		})
		expect(await handler({ ...args, attempt: 1 })).toMatchObject({
			status: 'drovr-owned',
		})
		expect(mocks.enterOwnedSkillsSubscriber).toHaveBeenCalledOnce()
		expect(mocks.requestDoi).not.toHaveBeenCalled()
	})

	it('master off preserves owned entry and birth processing with zero shadow Kit calls', async () => {
		vi.stubEnv('AIH_KIT_MIRROR_WRITES_ENABLED', 'false')
		const { step } = createDurableStep()
		const result = await runAttempt(step, 0)
		expect(result).toMatchObject({
			status: 'planned',
			contactId: 'contact_1',
			captureEventId: 'capture_1',
		})
		expect(mocks.enterSkillsNewsletterSubscriber).toHaveBeenCalledOnce()
		expect(mocks.subscribeToKitListWithoutFields).not.toHaveBeenCalled()
		expect(step.run.mock.calls.map(([id]) => id)).toContain(
			'record-old-newsletter-enrollment-request',
		)
	})

	it('retries long enough to outlast a production deploy window', () => {
		// 2026-09-25 17:07–17:10Z: every run 401'd at the edge for ~3 minutes.
		// drovr-events-deliver (retries 6) came through; this function (3) gave
		// up and a direct-form signup has nothing else to re-deliver it.
		expect(fn.config.retries).toBeGreaterThanOrEqual(6)
	})

	it('states the independent-step worst-case provider-call bound', () => {
		expect(fn.config).toMatchObject({
			retries: 6,
			concurrency: 1,
			throttle: { limit: 1, period: '2s' },
		})
		expect(PAUSED_SEQUENCE_MAX_PROVIDER_CALLS).toBe(2 * (fn.config.retries + 1))
	})

	it('passes the isolated shadow observer beside the production entry', async () => {
		const { step } = createDurableStep()

		await runAttempt(step, 0)

		expect(mocks.enterSkillsNewsletterSubscriber).toHaveBeenCalledWith(
			expect.objectContaining({
				shadowObserver: mocks.shadowObserveSignup,
				allowWrite: true,
			}),
		)
	})

	it.each([
		[undefined, false],
		['false', false],
		['true', true],
	] as const)(
		'zone capture follows AIH_DEADLINE_TIMEZONE_CAPTURE_ENABLED=%s alone',
		async (value, expected) => {
			const before = process.env.AIH_DEADLINE_TIMEZONE_CAPTURE_ENABLED
			if (value === undefined)
				delete process.env.AIH_DEADLINE_TIMEZONE_CAPTURE_ENABLED
			else process.env.AIH_DEADLINE_TIMEZONE_CAPTURE_ENABLED = value
			try {
				const { step } = createDurableStep()
				await runAttempt(step, 0)
				expect(mocks.enterSkillsNewsletterSubscriber).toHaveBeenCalledWith(
					expect.objectContaining({ deadlineTimeZoneCaptureEnabled: expected }),
				)
			} finally {
				if (before === undefined)
					delete process.env.AIH_DEADLINE_TIMEZONE_CAPTURE_ENABLED
				else process.env.AIH_DEADLINE_TIMEZONE_CAPTURE_ENABLED = before
			}
		},
	)

	it('persists the sequence probe before running the fallback tag step', async () => {
		mocks.subscribeToKitListWithoutFields.mockRejectedValueOnce(
			convertKitError(400),
		)
		const { step, results } = createDurableStep()

		await runAttempt(step, 0)

		expect(mocks.subscribeToKitListWithoutFields).toHaveBeenNthCalledWith(1, {
			listId: '2625552',
			listType: 'sequence',
			user: { email: 'learner@example.com', name: 'Learner' },
		})
		expect(mocks.subscribeToKitListWithoutFields).toHaveBeenNthCalledWith(2, {
			listId: '22309615',
			listType: 'tag',
			user: { email: 'learner@example.com', name: 'Learner' },
		})
		expect(results.get('probe-shadow-newsletter-sequence')).toEqual({
			status: 'deferred',
		})
		expect(results.get('tag-shadow-newsletter-backfill')).toEqual({
			status: 'tagged',
		})
	})

	it('touches no Kit list and assigns no owner for a held signup', async () => {
		mocks.enterSkillsNewsletterSubscriber.mockResolvedValueOnce({
			status: 'held',
			contactId: 'contact_held',
			captureEventId: 'capture_held',
			entry: {
				counts: { planned: 0, blocked: 0, idempotentNoop: 0 },
				results: [],
			},
		})
		const { step, results } = createDurableStep()

		await runAttempt(step, 0)

		expect(mocks.subscribeToKitListWithoutFields).not.toHaveBeenCalled()
		expect(results.has('probe-shadow-newsletter-sequence')).toBe(false)
		expect(results.has('assign-shadow-newsletter-owner')).toBe(false)
		expect(
			mocks.ensureShadowNewsletterOwnershipAssignment,
		).not.toHaveBeenCalled()
		expect(mocks.log.info).toHaveBeenCalledWith(
			'subscriber_funnel.legacy_newsletter_enrollment_skipped',
			expect.objectContaining({ contactId: 'contact_held', reason: 'held' }),
		)
	})

	it('skips legacy Kit enrollment for a drovr-owned contact', async () => {
		mocks.enterSkillsNewsletterSubscriber.mockResolvedValueOnce({
			status: 'drovr-owned',
			contactId: 'contact_1',
			captureEventId: 'capture_1',
			entry: {
				counts: { planned: 0, blocked: 0, idempotentNoop: 0 },
				results: [],
			},
		})
		const { step, results } = createDurableStep()

		await runAttempt(step, 0)

		expect(mocks.subscribeToKitListWithoutFields).not.toHaveBeenCalled()
		expect(results.has('probe-shadow-newsletter-sequence')).toBe(false)
		expect(results.get('assign-shadow-newsletter-owner')).toEqual({
			id: 'newsletter-owner-1',
		})
		expect(
			mocks.ensureShadowNewsletterOwnershipAssignment,
		).toHaveBeenCalledWith({
			repository: expect.anything(),
			contactId: 'contact_1',
			providerIdentityId: 'identity_1',
			kitSubscriberId: 'kit_1',
			email: 'learner@example.com',
			name: 'Learner',
			occurredAt: '2026-08-07T12:00:00.000Z',
			source: 'drovr-owned-signup',
		})
		expect(mocks.log.info).toHaveBeenCalledWith(
			'subscriber_funnel.legacy_newsletter_enrollment_skipped',
			expect.objectContaining({
				contactId: 'contact_1',
				reason: 'drovr-owned',
			}),
		)
	})

	it('uses RetryAfterError instead of an in-process 429 retry', async () => {
		mocks.subscribeToKitListWithoutFields.mockRejectedValue(
			convertKitError(429),
		)
		const { step } = createDurableStep()

		const error = await runAttempt(step, 0).catch((cause) => cause)

		expect(error).toBeInstanceOf(RetryAfterError)
		if (!(error instanceof RetryAfterError)) throw error
		expect(error.retryAfter).toBe(String(KIT_RATE_LIMIT_DELAY_MS / 1_000))
		expect(mocks.subscribeToKitListWithoutFields).toHaveBeenCalledTimes(1)
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'kit.write.retry',
			expect.objectContaining({
				attempt: 1,
				delayMs: KIT_RATE_LIMIT_DELAY_MS,
				delaySource: 'rate-limit-window',
				providerCalls: 1,
			}),
		)
	})

	it('honors provider Retry-After through the durable retry error', async () => {
		mocks.subscribeToKitListWithoutFields.mockRejectedValue(
			convertKitError(429, { 'retry-after': '120' }),
		)
		const { step } = createDurableStep()

		const error = await runAttempt(step, 0).catch((cause) => cause)

		expect(error).toBeInstanceOf(RetryAfterError)
		if (!(error instanceof RetryAfterError)) throw error
		expect(error.retryAfter).toBe('120')
	})

	it('reuses the 400 probe when the durable tag retry recovers', async () => {
		mocks.subscribeToKitListWithoutFields
			.mockRejectedValueOnce(convertKitError(400))
			.mockRejectedValueOnce(convertKitError(429))
			.mockResolvedValueOnce({})
		const { step } = createDurableStep()

		await expect(runAttempt(step, 0)).rejects.toBeInstanceOf(RetryAfterError)
		await expect(runAttempt(step, 1)).resolves.toEqual(
			expect.objectContaining({ contactId: 'contact_1' }),
		)

		expect(mocks.subscribeToKitListWithoutFields).toHaveBeenCalledTimes(3)
		expect(
			mocks.subscribeToKitListWithoutFields.mock.calls.filter(
				([options]) => options.listType === 'sequence',
			),
		).toHaveLength(1)
		expect(mocks.log.info).toHaveBeenCalledWith(
			'kit.write.outcome',
			expect.objectContaining({
				operation: 'shadow-backfill-tag',
				outcome: 'recovered',
				attempts: 2,
			}),
		)
	})

	it('caps an immediate paused probe plus configured tag attempts', async () => {
		const persistent429 = convertKitError(429)
		mocks.subscribeToKitListWithoutFields
			.mockRejectedValueOnce(convertKitError(400))
			.mockRejectedValue(persistent429)
		const { step } = createDurableStep()
		const failures: unknown[] = []

		for (
			let attempt = 0;
			attempt <= SKILLS_NEWSLETTER_PATH_RETRIES;
			attempt++
		) {
			try {
				await runAttempt(step, attempt)
			} catch (error) {
				failures.push(error)
			}
		}

		expect(
			failures.slice(0, -1).every((error) => error instanceof RetryAfterError),
		).toBe(true)
		expect(failures.at(-1)).toBe(persistent429)
		expect(mocks.subscribeToKitListWithoutFields).toHaveBeenCalledTimes(
			1 + (SKILLS_NEWSLETTER_PATH_RETRIES + 1),
		)
		expect(
			mocks.subscribeToKitListWithoutFields.mock.calls.filter(
				([options]) => options.listType === 'sequence',
			),
		).toHaveLength(1)
		expect(
			mocks.subscribeToKitListWithoutFields.mock.calls.filter(
				([options]) => options.listType === 'tag',
			),
		).toHaveLength(SKILLS_NEWSLETTER_PATH_RETRIES + 1)
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'kit.write.outcome',
			expect.objectContaining({
				operation: 'shadow-backfill-tag',
				outcome: 'exhausted',
				attempts: SKILLS_NEWSLETTER_PATH_RETRIES + 1,
				providerCalls: 1,
				maxProviderCallsForOperation: SKILLS_NEWSLETTER_PATH_RETRIES + 1,
				maxProviderCallsForPausedEvent: PAUSED_SEQUENCE_MAX_PROVIDER_CALLS,
			}),
		)
	})

	it('bounds sequence retries then 400 plus independent tag exhaustion', async () => {
		const persistent429 = convertKitError(429)
		let sequenceCalls = 0
		let tagCalls = 0
		mocks.subscribeToKitListWithoutFields.mockImplementation(
			async ({ listType }: { listType: 'sequence' | 'tag' }) => {
				if (listType === 'sequence') {
					sequenceCalls += 1
					throw sequenceCalls <= SKILLS_NEWSLETTER_PATH_RETRIES
						? convertKitError(429)
						: convertKitError(400)
				}
				tagCalls += 1
				throw persistent429
			},
		)
		const { step } = createDurableStep({
			yieldAfterSuccess: new Set(['probe-shadow-newsletter-sequence']),
		})
		const sequenceFailures: unknown[] = []
		const tagFailures: unknown[] = []

		for (let attempt = 0; attempt < SKILLS_NEWSLETTER_PATH_RETRIES; attempt++) {
			await runAttempt(step, attempt).catch((error) => {
				sequenceFailures.push(error)
			})
		}
		await expect(
			runAttempt(step, SKILLS_NEWSLETTER_PATH_RETRIES),
		).rejects.toBeInstanceOf(DurableStepCompleted)

		// Inngest resets the attempt counter when the completed sequence step gives
		// way to the independent fallback-tag step.
		for (
			let attempt = 0;
			attempt <= SKILLS_NEWSLETTER_PATH_RETRIES;
			attempt++
		) {
			await runAttempt(step, attempt).catch((error) => {
				tagFailures.push(error)
			})
		}

		expect(
			sequenceFailures.every((error) => error instanceof RetryAfterError),
		).toBe(true)
		expect(
			tagFailures
				.slice(0, -1)
				.every((error) => error instanceof RetryAfterError),
		).toBe(true)
		expect(tagFailures.at(-1)).toBe(persistent429)
		expect(sequenceCalls).toBe(SKILLS_NEWSLETTER_PATH_RETRIES + 1)
		expect(tagCalls).toBe(SKILLS_NEWSLETTER_PATH_RETRIES + 1)
		expect(mocks.subscribeToKitListWithoutFields).toHaveBeenCalledTimes(
			PAUSED_SEQUENCE_MAX_PROVIDER_CALLS,
		)
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'kit.write.outcome',
			expect.objectContaining({
				operation: 'shadow-backfill-tag',
				outcome: 'exhausted',
				attempts: SKILLS_NEWSLETTER_PATH_RETRIES + 1,
				maxProviderCallsForOperation: SKILLS_NEWSLETTER_PATH_RETRIES + 1,
				maxProviderCallsForPausedEvent: PAUSED_SEQUENCE_MAX_PROVIDER_CALLS,
			}),
		)
	})

	it('does not retry a successful POST with an unresolved subscriber', async () => {
		mocks.subscribeToKitListWithoutFields.mockRejectedValue(
			new KitSubscribeError({ code: 'unresolved' }),
		)
		const { step } = createDurableStep()

		await expect(runAttempt(step, 0)).rejects.toBeInstanceOf(NonRetriableError)
		expect(mocks.subscribeToKitListWithoutFields).toHaveBeenCalledTimes(1)
	})
})
