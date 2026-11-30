import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SIGNUP_SURVEY_OWNERSHIP_SECONDS } from '@/lib/signup-survey/token'

const mocks = vi.hoisted(() => ({
	createFunction: vi.fn(
		(config: unknown, trigger: unknown, handler: unknown) => ({
			config,
			trigger,
			handler,
		}),
	),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	enabled: vi.fn(),
	proof: vi.fn(),
}))

vi.mock('@/inngest/inngest.server', () => ({
	inngest: { createFunction: mocks.createFunction },
}))
vi.mock('@/lib/subscriber-marketing/drovr-shadow-emitter', () => ({
	drovrApiKeyForTenant: () => 'key',
	DROVR_SKILLS_COURSE_JOURNEY_ID: 'value-path-skills-course',
}))
vi.mock('@/lib/subscriber-marketing/drovr-unsubscribe-page', () => ({
	resolveDrovrApiBaseUrl: () => 'https://drovr.test',
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@/lib/signup-survey/enabled.server', () => ({
	signupSurveyEnabled: mocks.enabled,
}))

vi.mock('@/lib/signup-survey/request-state.server', () => ({
	readSignupSurveyOwnership: mocks.proof,
}))

const { interestFactRecord } = await import('./interest-fact-record')
const handler = (interestFactRecord as any).handler as (ctx: unknown) => any

const data = {
	email: 'Human@example.test',
	fieldKey: 'survey_goal:response-1',
	expressedAt: '2026-10-28T17:20:00.000Z',
	via: 'survey' as const,
	survey: {
		rowId: 'response-1',
		questionId: 'aih_value_path_next_path_interest',
		answer: 'team_workflows',
	},
}
const step = {
	run: async (_id: string, fn: () => unknown) =>
		JSON.parse(JSON.stringify((await fn()) ?? null)),
	sleepUntil: vi.fn(),
	sleep: vi.fn(),
}

/** Inngest retries a throwing step; model that as run-again-until-it-returns. */
async function withRetries(ctx: unknown, attempts = 5) {
	for (let i = 1; ; i++) {
		try {
			return await handler(ctx)
		} catch (error) {
			if (i >= attempts) throw error
		}
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
	vi.stubEnv('AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED', 'true')
	vi.stubEnv('AIH_DROVR_SIGNUP_SURVEY_GOALS_ENABLED', 'true')
	mocks.enabled.mockResolvedValue(true)
	mocks.proof.mockResolvedValue('doi-contact')
})

describe('interest-fact-record survey goal facts', () => {
	it('retries a drovr 503 and records once', async () => {
		const recordBodies: string[] = []
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (String(url).endsWith('/resolve_contacts'))
					return Response.json({
						results: [{ index: 0, status: 'resolved', contactId: 'c-1' }],
					})
				recordBodies.push(String(init?.body))
				return recordBodies.length === 1
					? new Response('down', { status: 503 })
					: Response.json({ inserted: 1, duplicates: 0, conflicts: [] })
			}),
		)
		await expect(
			withRetries({ event: { data, ts: 1 }, step }),
		).resolves.toEqual({ survey: 'recorded' })
		expect(recordBodies).toHaveLength(2)
		expect(recordBodies[1]).toBe(recordBodies[0])
		expect(JSON.parse(recordBodies[1]!).facts[0].sourceId).toBe(
			JSON.stringify(['aihero', 'AI_QuestionResponse', 'response-1']),
		)
	})

	const signup = {
		...data,
		fieldKey: 'signup_survey_goal:response-1',
		survey: {
			...data.survey,
			signupDoi: {
				contactId: 'doi-contact',
				formId: 'skills-newsletter',
				sessionId: 'test-session',
			},
		},
	}
	const listState = (
		state: 'unconfirmed' | 'confirmed',
		formId = 'skills-newsletter',
	) =>
		Response.json({
			contactId: 'doi-contact',
			kitSubscriberId: null,
			tenantId: 'org-aihero',
			scope: 'all',
			state,
			forms: [{ formId, state }],
			stops: [],
			unknownReason: null,
		})
	it('accepts the matching form transition and sends to that DOI contact, once', async () => {
		const fetcher = vi
			.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
			.mockResolvedValueOnce(new Response(null, { status: 404 }))
			.mockResolvedValueOnce(listState('unconfirmed'))
			.mockResolvedValueOnce(listState('confirmed'))
			.mockResolvedValueOnce(
				Response.json({ inserted: 1, duplicates: 0, conflicts: [] }),
			)
		vi.stubGlobal('fetch', fetcher)
		await expect(handler({ event: { data: signup }, step })).resolves.toEqual({
			survey: 'recorded',
		})
		expect(fetcher.mock.calls.slice(0, 3).map(([url]) => url)).toEqual(
			Array(3).fill(
				'https://drovr.test/contact-list-state?contactId=doi-contact',
			),
		)
		expect(fetcher.mock.calls[3]?.[0]).toBe(
			'https://drovr.test/record_interest_facts',
		)
		expect(JSON.parse(String(fetcher.mock.calls[3]?.[1]?.body)).facts).toEqual([
			expect.objectContaining({
				contactId: 'doi-contact',
				role: 'team_workflows',
				kind: 'survey.answer.stated.aih_value_path_next_path_interest',
			}),
		])
	})

	it('retains ownership through the last confirmation poll despite a late start', async () => {
		const maxWait = 24 * 60 * 60
		let elapsed = 90 // The queued event started 90 seconds after ownership was saved.
		mocks.proof.mockImplementation(async () =>
			elapsed < SIGNUP_SURVEY_OWNERSHIP_SECONDS ? 'doi-contact' : null,
		)
		const fetcher = vi.fn(async (url: string) =>
			url.endsWith('/record_interest_facts')
				? Response.json({ inserted: 1, duplicates: 0, conflicts: [] })
				: listState(elapsed >= maxWait ? 'confirmed' : 'unconfirmed'),
		)
		vi.stubGlobal('fetch', fetcher)
		const delays = new Map([
			['10s', 10],
			['290s', 290],
			['55m', 3300],
			['23h', 82800],
		])
		await expect(
			handler({
				event: { data: signup },
				step: {
					...step,
					sleep: async (_id: string, delay: string) => {
						elapsed += delays.get(delay) ?? 0
					},
				},
			}),
		).resolves.toEqual({ survey: 'recorded' })
		expect(elapsed).toBe(maxWait + 90)
		expect(fetcher).toHaveBeenCalledTimes(6)
	})

	it('never reads consent or posts for an answer from another browser', async () => {
		mocks.proof.mockResolvedValue('someone-else')
		// The victim later confirms in their own browser. A provider consent
		// transition alone must not turn the attacker's answer into their fact.
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(listState('unconfirmed'))
			.mockResolvedValueOnce(listState('confirmed'))
			.mockResolvedValueOnce(
				Response.json({ inserted: 1, duplicates: 0, conflicts: [] }),
			)
		vi.stubGlobal('fetch', fetcher)
		await expect(handler({ event: { data: signup }, step })).resolves.toEqual({
			survey: 'local-only-proof-or-consent-timeout',
		})
		expect(fetcher).not.toHaveBeenCalled()
		expect(mocks.log.info).toHaveBeenCalledWith(
			'survey.interest_fact.recorded',
			{
				rowId: 'response-1',
				outcome: 'local-only-proof-or-consent-timeout',
			},
		)
	})

	it('can forward an already-confirmed form when this grant has proof', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(listState('confirmed'))
			.mockResolvedValueOnce(
				Response.json({ inserted: 1, duplicates: 0, conflicts: [] }),
			)
		vi.stubGlobal('fetch', fetcher)
		await expect(handler({ event: { data: signup }, step })).resolves.toEqual({
			survey: 'recorded',
		})
		expect(fetcher.mock.calls[1]?.[0]).toContain('/record_interest_facts')
	})

	it.each(['pending', 'other-form', 'flag-off', 'kill-switch'])(
		'ends without posting or throwing for %s',
		async (mode) => {
			const fetcher = vi.fn(async (url: string) => {
				expect(url).toContain('/contact-list-state?')
				return mode === 'other-form'
					? listState('confirmed', 'some-other-form')
					: listState('unconfirmed')
			})
			vi.stubGlobal('fetch', fetcher)
			if (mode === 'flag-off') mocks.enabled.mockResolvedValue(false)
			if (mode === 'kill-switch')
				vi.stubEnv('AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED', 'false')
			const expected =
				mode === 'flag-off' || mode === 'kill-switch'
					? 'disabled'
					: 'local-only-proof-or-consent-timeout'
			await expect(handler({ event: { data: signup }, step })).resolves.toEqual(
				{
					survey: expected,
				},
			)
			expect(fetcher).toHaveBeenCalledTimes(expected === 'disabled' ? 0 : 5)
		},
	)

	it.each(['all', 'value-path-skills-course'])(
		'honors the %s stop without a fact write',
		async (scope) => {
			const state = await listState('unconfirmed').json()
			state.stops = [
				{
					scope,
					reason: 'unsubscribed',
					createdAt: '2026-10-28T17:20:00.000Z',
				},
			]
			const fetcher = vi.fn().mockResolvedValue(Response.json(state))
			vi.stubGlobal('fetch', fetcher)
			await expect(handler({ event: { data: signup }, step })).resolves.toEqual(
				{ survey: 'stopped' },
			)
			expect(fetcher).toHaveBeenCalledTimes(1)
		},
	)

	it('throws on an unavailable flag instead of completing the durable step as disabled', async () => {
		const fetcher = vi.fn()
		vi.stubGlobal('fetch', fetcher)
		mocks.enabled.mockRejectedValueOnce(new Error('temporary Redis outage'))
		await expect(handler({ event: { data: signup }, step })).rejects.toThrow(
			'temporary Redis outage',
		)
		expect(fetcher).not.toHaveBeenCalled()
	})

	it('checks the survey rollback again after confirmation, before sending a goal', async () => {
		const fetcher = vi
			.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
			.mockResolvedValueOnce(listState('unconfirmed'))
			.mockResolvedValueOnce(listState('confirmed'))
		mocks.enabled
			.mockResolvedValueOnce(true)
			.mockResolvedValueOnce(true)
			.mockResolvedValueOnce(false)
		vi.stubGlobal('fetch', fetcher)
		await expect(handler({ event: { data: signup }, step })).resolves.toEqual({
			survey: 'disabled',
		})
		expect(fetcher).toHaveBeenCalledTimes(2)
		expect(
			fetcher.mock.calls.every(([url]) =>
				String(url).includes('/contact-list-state?'),
			),
		).toBe(true)
	})

	it('is keyed per answer row so a repeat send is one run', () => {
		expect((interestFactRecord as any).config.idempotency).toBe(
			'event.data.email + ":" + event.data.fieldKey',
		)
	})
})
