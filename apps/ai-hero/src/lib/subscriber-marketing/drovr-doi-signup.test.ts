import { describe, expect, it, vi } from 'vitest'

const replayLiveContactOwnership = vi.hoisted(() => vi.fn(async () => 0))
vi.mock('./contact-ownership-replay-live', () => ({
	replayLiveContactOwnership,
}))

import {
	contactEmailWriteValues,
	emailEquivalenceKey,
} from './contact-email-equivalence'
import { InMemorySubscriberMarketingRepository } from './dry-run'
import {
	buildDrovrSignupRequest,
	chooseDoiSignupContact,
	DoiSignupContactAmbiguousError,
	DOI_DROVR_FORM_IDS,
	DOI_REQUESTED_EVENT_TYPE,
	doiAppliesTo,
	drovrSignupKitFormId,
	DrovrSignupRefusedError,
	DrovrSignupRetryableError,
	parseDrovrDoiConfig,
	parseDrovrSignupDeliveryConfig,
	postDrovrSignup,
	resolveDoiSignupContact,
} from './drovr-doi-signup'
import { mapDrovrShadowFact } from './drovr-shadow-emitter'

const reachable = {
	DROVR_API_BASE_URL: 'https://drovr.test',
	DROVR_API_KEY_ORG_AIHERO: 'drovr_key',
}
const now = '2026-09-25T07:00:00.000Z'

describe('DROVR_DOI_FORMS (the kill switch)', () => {
	it('is off when unset, empty, junk, an unknown form, or drovr is not configured', () => {
		expect(parseDrovrDoiConfig(reachable)).toBeUndefined()
		expect(
			parseDrovrDoiConfig({ ...reachable, DROVR_DOI_FORMS: '' }),
		).toBeUndefined()
		expect(
			parseDrovrDoiConfig({ ...reachable, DROVR_DOI_FORMS: 'yes' }),
		).toBeUndefined()
		expect(
			parseDrovrDoiConfig({ ...reachable, DROVR_DOI_FORMS: '1234' }),
		).toBeUndefined()
		expect(parseDrovrDoiConfig({ DROVR_DOI_FORMS: '9376133' })).toBeUndefined()
		expect(
			parseDrovrDoiConfig({
				DROVR_DOI_FORMS: '9376133',
				DROVR_API_BASE_URL: 'https://drovr.test',
			}),
		).toBeUndefined()
		expect(doiAppliesTo(undefined, 9376133, 'a@example.com')).toBe(false)
	})

	it('turns the Skills form on for an address allowlist, case-insensitively', () => {
		const config = parseDrovrDoiConfig({
			...reachable,
			DROVR_DOI_FORMS: '9376133:Canary@Example.com|other@example.com',
		})
		expect(doiAppliesTo(config, 9376133, ' canary@example.COM ')).toBe(true)
		expect(doiAppliesTo(config, 9376133, 'someone@example.com')).toBe(false)
		expect(doiAppliesTo(config, 1234, 'canary@example.com')).toBe(false)
	})

	it('turns the Skills form on for everyone, and derives the base URL from the ingest URL', () => {
		const config = parseDrovrDoiConfig({
			DROVR_DOI_FORMS: '9376133',
			DROVR_SHADOW_INGEST_URL: 'https://api.drovr.test/events',
			DROVR_API_KEY_ORG_AIHERO: 'drovr_key',
		})
		expect(config?.baseUrl).toBe('https://api.drovr.test')
		expect(doiAppliesTo(config, 9376133, 'anyone@example.com')).toBe(true)
	})
})

describe('Kit form 8447166 (the default form)', () => {
	it('maps to the skills-newsletter drovr form and turns on by its own id', () => {
		expect(DOI_DROVR_FORM_IDS.get(8447166)).toBe('skills-newsletter')
		const config = parseDrovrDoiConfig({
			...reachable,
			DROVR_DOI_FORMS: '8447166',
		})
		expect(doiAppliesTo(config, 8447166, 'anyone@example.com')).toBe(true)
		expect(doiAppliesTo(config, 9376133, 'anyone@example.com')).toBe(false)
	})

	it('takes a post with no listId as the default form, plain newsletter asks only', () => {
		const plain = { fields: { source: 'primary-newsletter-cta' } }
		expect(drovrSignupKitFormId({}, '8447166')).toBe(8447166)
		expect(drovrSignupKitFormId(plain, '8447166')).toBe(8447166)
		expect(drovrSignupKitFormId({ ...plain, listId: '' }, 8447166)).toBe(
			8447166,
		)
		expect(drovrSignupKitFormId({ listId: 8447166 }, 'other')).toBe(8447166)
		// Waitlist and interest posts carry fields drovr's signup drops.
		const waitlist = { fields: { waitlist_cohort_x: '2026-10-29' } }
		expect(drovrSignupKitFormId(waitlist, '8447166')).toBeUndefined()
		expect(
			drovrSignupKitFormId({ ...waitlist, listId: 8447166 }, '1'),
		).toBeUndefined()
		expect(drovrSignupKitFormId({ fields: 'junk' }, '8447166')).toBeUndefined()
	})

	it('leaves unmapped forms and an unset default on Kit, and 9376133 as it was', () => {
		expect(drovrSignupKitFormId({}, undefined)).toBeUndefined()
		expect(drovrSignupKitFormId({}, '1234')).toBeUndefined()
		expect(drovrSignupKitFormId({ listId: 1234 }, '8447166')).toBeUndefined()
		// The skills form named explicitly keeps its fields, as before.
		expect(
			drovrSignupKitFormId(
				{ listId: 9376133, fields: { skills_course: 'yes' } },
				'8447166',
			),
		).toBe(9376133)
		// A listId-less waitlist never takes DOI, whatever the default is.
		expect(
			drovrSignupKitFormId({ fields: { waitlist_x: 'y' } }, '9376133'),
		).toBeUndefined()
	})
})

describe('delivery config (independent of the intake flag)', () => {
	it('delivers a queued signup after DROVR_DOI_FORMS is turned off', () => {
		expect(parseDrovrDoiConfig(reachable)).toBeUndefined()
		expect(parseDrovrSignupDeliveryConfig(reachable)).toEqual({
			baseUrl: 'https://drovr.test',
			apiKey: 'drovr_key',
		})
		expect(
			parseDrovrSignupDeliveryConfig({
				DROVR_API_BASE_URL: 'https://drovr.test',
			}),
		).toBeUndefined()
	})
})

describe('resolveDoiSignupContact', () => {
	const setup = () => new InMemorySubscriberMarketingRepository()

	it('creates the contact with an ai-hero identity and a doi-requested event that drovr maps to nothing', async () => {
		const repository = setup()
		const { contactId } = await resolveDoiSignupContact({
			repository: repository as never,
			findContactsByEmailKey: async () => [],
			onAmbiguousResolved: vi.fn(),
			email: 'Learner@Example.com',
			name: 'Ada',
			drovrFormId: 'skills-newsletter',
			now,
		})

		expect(repository.contacts.get(contactId)?.email).toBe(
			'learner@example.com',
		)
		const events = Array.from(repository.contactEvents.values())
		expect(events.map((event) => event.eventType)).toEqual([
			DOI_REQUESTED_EVENT_TYPE,
		])
		expect(events[0]?.provider).toBe('ai-hero')
		// No value-path birth before confirmation.
		expect(
			mapDrovrShadowFact({ kind: 'contact-event', event: events[0]! }),
		).toEqual([])
		expect(
			Array.from(repository.providerIdentities.values()).map(
				(identity) => identity.provider,
			),
		).toEqual(['ai-hero'])
	})

	it('rechecks even a day-20 repeat and preserves the original fact', async () => {
		const repository = setup()
		const signup = (now: string) =>
			resolveDoiSignupContact({
				repository,
				findContactsByEmailKey: async () => [],
				onAmbiguousResolved: vi.fn(),
				email: 'repeat@example.test',
				drovrFormId: 'skills-newsletter',
				now,
			})
		const original = '2026-11-01T00:00:00.000Z'
		expect((await signup(original)).repeatSignup).toBe(false)
		expect((await signup('2026-11-21T00:00:00.000Z')).repeatSignup).toBe(true)
		expect((await signup('2026-11-23T00:00:00.000Z')).repeatSignup).toBe(true)
		expect([...repository.contactEvents.values()]).toMatchObject([
			{ occurredAt: original },
		])
	})

	it('reuses the contact that already has this address, never a duplicate', async () => {
		const repository = setup()
		const existing = await repository.createContact({
			...contactEmailWriteValues('learner@example.com'),
			userId: null,
			name: null,
			lifecycle: 'new',
			isProvisional: true,
			createdAt: now,
			updatedAt: now,
		} as never)
		const findContactsByEmailKey = vi.fn(async () => [
			{ ...existing, userId: existing.userId ?? null },
		])
		const onAmbiguousResolved = vi.fn()

		const first = await resolveDoiSignupContact({
			repository: repository as never,
			findContactsByEmailKey,
			onAmbiguousResolved,
			email: ' LEARNER@example.com',
			drovrFormId: 'skills-newsletter',
			now,
		})
		const again = await resolveDoiSignupContact({
			repository: repository as never,
			findContactsByEmailKey,
			onAmbiguousResolved,
			email: 'learner@example.com',
			drovrFormId: 'skills-newsletter',
			now,
		})

		expect(first.contactId).toBe(existing.id)
		expect(again.contactId).toBe(existing.id)
		expect(repository.contacts.size).toBe(1)
		// The identity links on the first signup; the repeat finds it directly.
		expect(findContactsByEmailKey).toHaveBeenCalledTimes(1)
		expect(onAmbiguousResolved).not.toHaveBeenCalled()
		expect(repository.contactEvents.size).toBe(1)
	})

	it.each([
		{
			users: [null, null],
			expectedIndex: 0,
			rule: 'oldest-created-at-then-id',
		},
		{ users: [null, 'user-1'], expectedIndex: 1, rule: 'single-user' },
		{
			users: ['user-1', 'user-2'],
			expectedIndex: 0,
			rule: 'oldest-created-at-then-id',
		},
	])(
		'resolves duplicates with $rule (users: $users) and links the chosen contact',
		async ({ users, expectedIndex, rule }) => {
			const repository = setup()
			const candidates = await Promise.all(
				users.map((userId, index) =>
					repository.createContact({
						...contactEmailWriteValues('learner@example.test'),
						userId,
						name: null,
						lifecycle: 'new',
						isProvisional: true,
						createdAt: index === 0 ? '2026-07-16T00:00:00.000Z' : now,
						updatedAt: now,
					} as never),
				),
			)
			const onAmbiguousResolved = vi.fn()
			const result = await resolveDoiSignupContact({
				repository: repository as never,
				findContactsByEmailKey: async () =>
					[...candidates].reverse().map((candidate) => ({
						...candidate,
						userId: candidate.userId ?? null,
					})),
				onAmbiguousResolved,
				email: 'learner@example.test',
				drovrFormId: 'skills-newsletter',
				now,
			})
			expect(result.contactId).toBe(candidates[expectedIndex]!.id)
			expect(repository.contacts.size).toBe(2)
			expect(
				await repository.findProviderIdentity(
					'ai-hero',
					`doi-email:${emailEquivalenceKey('learner@example.test')}`,
				),
			).toMatchObject({ contactId: result.contactId })
			expect(onAmbiguousResolved).toHaveBeenCalledTimes(1)
			expect(onAmbiguousResolved).toHaveBeenCalledWith({
				candidateCount: 2,
				rule,
			})
		},
	)

	it('breaks timestamp ties by id, independent of candidate order', () => {
		const a = { id: 'contact-a', userId: null, createdAt: now }
		const b = { ...a, id: 'contact-b' }
		expect(chooseDoiSignupContact([b, a]).contactId).toBe(a.id)
		expect(chooseDoiSignupContact([a, b]).contactId).toBe(a.id)
	})

	it('counts every candidate and finds a user beyond the first two', async () => {
		const repository = setup()
		const chosen = await repository.createContact({
			...contactEmailWriteValues('learner@example.test'),
			userId: 'user-1',
			name: null,
			lifecycle: 'new',
			isProvisional: true,
			createdAt: now,
			updatedAt: now,
		} as never)
		const onAmbiguousResolved = vi.fn()
		const result = await resolveDoiSignupContact({
			repository: repository as never,
			findContactsByEmailKey: async () => [
				{ id: 'contact-a', userId: null, createdAt: now },
				{ id: 'contact-b', userId: null, createdAt: now },
				{ ...chosen, userId: chosen.userId ?? null },
			],
			onAmbiguousResolved,
			email: 'learner@example.test',
			drovrFormId: 'skills-newsletter',
			now,
		})
		expect(result.contactId).toBe(chosen.id)
		expect(onAmbiguousResolved).toHaveBeenCalledTimes(1)
		expect(onAmbiguousResolved).toHaveBeenCalledWith({
			candidateCount: 3,
			rule: 'single-user',
		})
	})

	it('refuses candidates whose creation dates cannot be ordered', () => {
		expect(() =>
			chooseDoiSignupContact([
				{ id: 'contact-a', userId: null, createdAt: 'invalid' },
				{ id: 'contact-b', userId: null, createdAt: now },
			]),
		).toThrow(DoiSignupContactAmbiguousError)
	})
})

describe('postDrovrSignup (POST /signups)', () => {
	const request = buildDrovrSignupRequest({
		contactId: 'contact-1',
		drovrFormId: 'skills-newsletter',
		occurredAt: now,
		submissionId: 'submission-1',
		page: 'https://www.aihero.dev/skills',
	})
	const config = (status: number, body?: unknown) => {
		const fetcher = vi.fn(
			async (_input: string | URL | Request, _init?: RequestInit) =>
				new Response(body === undefined ? null : JSON.stringify(body), {
					status,
				}),
		)
		return {
			fetcher,
			config: {
				baseUrl: 'https://drovr.test',
				apiKey: 'drovr_key',
				fetch: fetcher,
			},
		}
	}

	it('posts the contract body with the tenant key and answers drovr status', async () => {
		const { fetcher, config: c } = config(200, {
			status: 'awaiting-confirmation',
		})
		await expect(postDrovrSignup(request, c)).resolves.toBe(
			'awaiting-confirmation',
		)
		expect(String(fetcher.mock.calls[0]?.[0])).toBe(
			'https://drovr.test/signups',
		)
		const init = fetcher.mock.calls[0]?.[1]
		expect(init?.method).toBe('POST')
		expect((init?.headers as Record<string, string>).authorization).toBe(
			'Bearer drovr_key',
		)
		expect(JSON.parse(String(init?.body))).toEqual({
			tenantId: 'org-aihero',
			contactId: 'contact-1',
			formId: 'skills-newsletter',
			occurredAt: now,
			submissionId: 'submission-1',
			source: { page: 'https://www.aihero.dev/skills' },
		})
		for (const status of ['already-confirmed', 'suppressed'] as const) {
			await expect(
				postDrovrSignup(request, config(200, { status }).config),
			).resolves.toBe(status)
		}
	})

	it('throws retryable on 408, 429, 5xx, an unreadable reply or no network', async () => {
		for (const status of [408, 429, 500, 503]) {
			await expect(
				postDrovrSignup(request, config(status, {}).config),
			).rejects.toBeInstanceOf(DrovrSignupRetryableError)
		}
		await expect(
			postDrovrSignup(request, config(200, { status: 'maybe' }).config),
		).rejects.toBeInstanceOf(DrovrSignupRetryableError)
		await expect(
			postDrovrSignup(request, {
				baseUrl: 'https://drovr.test',
				apiKey: 'k',
				fetch: async () => {
					throw new TypeError('fetch failed')
				},
			}),
		).rejects.toBeInstanceOf(DrovrSignupRetryableError)
	})

	it('times out the ownership gate even with a custom fetch and never posts signup', async () => {
		replayLiveContactOwnership.mockImplementationOnce(
			() => new Promise(() => undefined),
		)
		const { fetcher, config: c } = config(200, {
			status: 'awaiting-confirmation',
		})
		await expect(
			postDrovrSignup(request, { ...c, timeoutMs: 30 }),
		).rejects.toMatchObject({
			name: 'DrovrSignupRetryableError',
			message: expect.stringContaining('timed out'),
		})
		expect(fetcher).not.toHaveBeenCalled()
		expect(replayLiveContactOwnership).toHaveBeenLastCalledWith(
			request.contactId,
			expect.objectContaining({
				fetcher,
				signal: expect.objectContaining({ aborted: true }),
			}),
			expect.any(Number),
		)
	})

	it('times out a 200 whose body stalls, as retryable', async () => {
		const stalled = postDrovrSignup(request, {
			baseUrl: 'https://drovr.test',
			apiKey: 'k',
			timeoutMs: 20,
			fetch: async () =>
				({
					status: 200,
					json: () => new Promise(() => undefined),
				}) as unknown as Response,
		})
		await expect(stalled).rejects.toBeInstanceOf(DrovrSignupRetryableError)
		await expect(stalled).rejects.toThrow(/timed out/)
	})

	it('times out a request with no headers at all, as retryable', async () => {
		await expect(
			postDrovrSignup(request, {
				baseUrl: 'https://drovr.test',
				apiKey: 'k',
				timeoutMs: 20,
				fetch: () => new Promise<Response>(() => undefined),
			}),
		).rejects.toThrow(/timed out/)
	})

	it('throws refused, naming drovr problem type, on another 4xx', async () => {
		const refused = postDrovrSignup(
			request,
			config(422, { type: 'urn:drovr:problem:unknown-form' }).config,
		)
		await expect(refused).rejects.toBeInstanceOf(DrovrSignupRefusedError)
		await expect(refused).rejects.toMatchObject({ httpStatus: 422 })
	})
})
