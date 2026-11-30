import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	after: vi.fn(),
	send: vi.fn(),
}))
vi.mock('next/server', () => ({ after: mocks.after }))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: mocks.send } }))
import {
	enqueueGoalInterestFact,
	recordGoalInterestFact,
	recordInterestFacts,
	recordScopeInterestFactBatches,
	scheduleGoalInterestFact,
} from './survey-interest-facts-live'
import {
	goalInterestFact,
	GOAL_QUESTION_ID,
	SCOPE_QUESTION_ID,
	type ScopeInterestFact,
} from './survey-interest-facts'

const config = { baseUrl: 'https://drovr.example.test/', apiKey: 'test-key' }
const row = {
	id: 'response-1',
	questionId: GOAL_QUESTION_ID,
	answer: 'team_workflows',
	createdAt: new Date('2026-10-28T17:20:00Z'),
	email: ' HUMAN@example.test ',
}
const resolutionResponse = () =>
	Response.json({
		results: [{ index: 0, status: 'resolved', contactId: 'drovr-contact' }],
	})
const acceptedResponse = () =>
	Response.json({
		inserted: 1,
		duplicates: 0,
		conflicts: [],
		nextMoves: [],
		extra: true,
	})

beforeEach(() => {
	vi.clearAllMocks()
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
	vi.stubEnv('AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED', 'true')
	vi.stubEnv('AIH_DROVR_SIGNUP_SURVEY_GOALS_ENABLED', 'true')
})

describe('live goal interest facts', () => {
	it.each([undefined, 'false', '1'])(
		'does not schedule when the rollout flag is %s',
		(flag) => {
			if (flag === undefined)
				delete process.env.AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED
			else vi.stubEnv('AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED', flag)
			scheduleGoalInterestFact(row, { info: vi.fn() })
			expect(mocks.after).not.toHaveBeenCalled()
		},
	)
	it.each([
		'AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED',
		'AIH_DROVR_SIGNUP_SURVEY_GOALS_ENABLED',
	])('does not schedule inline signup goals without %s', (key) => {
		delete process.env[key]
		scheduleGoalInterestFact(
			row,
			{ info: vi.fn() },
			{
				contactId: 'contact-a',
				formId: 'skills-newsletter',
			},
		)
		expect(mocks.after).not.toHaveBeenCalled()
	})

	it('cannot collide with the existing goal survey in Inngest even for the same row and email', async () => {
		scheduleGoalInterestFact(row, { info: vi.fn() })
		scheduleGoalInterestFact(
			row,
			{ info: vi.fn() },
			{
				contactId: 'contact-a',
				formId: 'skills-newsletter',
			},
		)
		for (const [send] of mocks.after.mock.calls) await send()
		expect(mocks.send.mock.calls.map(([sent]) => sent.data.fieldKey)).toEqual([
			'survey_goal:response-1',
			'signup_survey_goal:response-1',
		])
		expect(mocks.send.mock.calls.map(([sent]) => sent.id)).toEqual([
			'survey-goal-fact:response-1',
			'signup-survey-goal-fact:response-1',
		])
	})

	it('resolves through the existing client and posts the exact flat tenant/campaign payload', async () => {
		const fetcher = vi
			.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
			.mockResolvedValueOnce(resolutionResponse())
			.mockResolvedValueOnce(acceptedResponse())
		await expect(
			recordGoalInterestFact({ row, config, fetcher }),
		).resolves.toBe('recorded')
		expect(fetcher.mock.calls[0]?.[0]).toBe(
			'https://drovr.example.test/resolve_contacts',
		)
		expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
			items: [{ email: 'human@example.test' }],
		})
		expect(fetcher.mock.calls[1]?.[0]).toBe(
			'https://drovr.example.test/record_interest_facts',
		)
		const request = fetcher.mock.calls[1]?.[1]
		expect(request?.headers).toMatchObject({
			authorization: 'Bearer test-key',
		})
		expect(JSON.parse(String(request?.body))).toEqual({
			tenantId: 'org-aihero',
			campaignId: 'contact-segments',
			facts: [goalInterestFact({ ...row, contactId: 'drovr-contact' })],
		})
		expect(String(request?.body)).not.toMatch(/email|HUMAN|https:/)
	})
	it.each(['resolve', 'post', 'bad-ack', 'conflict'])(
		'throws on %s failure so the Inngest step retries',
		async (failure) => {
			const fetcher = vi.fn<
				Parameters<typeof fetch>,
				ReturnType<typeof fetch>
			>()
			if (failure === 'resolve')
				fetcher.mockRejectedValueOnce(new Error('private error'))
			else {
				fetcher.mockResolvedValueOnce(resolutionResponse())
				fetcher.mockResolvedValueOnce(
					failure === 'post'
						? new Response('private error', { status: 503 })
						: failure === 'bad-ack'
							? Response.json({})
							: Response.json({
									inserted: 0,
									duplicates: 0,
									conflicts: ['response-1'],
								}),
				)
			}
			await expect(
				recordGoalInterestFact({ row, config, fetcher }),
			).rejects.toThrow()
		},
	)
	it('a 503 on the first attempt retries and records once; the retry sends the same fact', async () => {
		const bodies: string[] = []
		const fetcher = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>(
			async (url, init) => {
				if (String(url).endsWith('/resolve_contacts'))
					return resolutionResponse()
				bodies.push(String(init?.body))
				return bodies.length === 1
					? new Response('down', { status: 503 })
					: acceptedResponse()
			},
		)
		await expect(
			recordGoalInterestFact({ row, config, fetcher }),
		).rejects.toThrow('interest-fact-http-failed')
		await expect(
			recordGoalInterestFact({ row, config, fetcher }),
		).resolves.toBe('recorded')
		expect(bodies).toHaveLength(2)
		expect(bodies[1]).toBe(bodies[0])
	})
	it('a repeated answer sends the same sourceId, so drovr dedupes it', async () => {
		const fetcher = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>(
			async (url) =>
				String(url).endsWith('/resolve_contacts')
					? resolutionResponse()
					: Response.json({ inserted: 0, duplicates: 1, conflicts: [] }),
		)
		await expect(
			recordGoalInterestFact({ row, config, fetcher }),
		).resolves.toBe('recorded')
		const fact = (n: number) =>
			JSON.parse(String(fetcher.mock.calls[n]?.[1]?.body)).facts?.[0]
		await recordGoalInterestFact({ row, config, fetcher })
		expect(fact(3)).toEqual(fact(1))
		expect(fact(1).sourceId).toBe(
			JSON.stringify(['aihero', 'AI_QuestionResponse', 'response-1']),
		)
	})
	it('does not post for a missing/conflicting contact or missing email', async () => {
		for (const status of ['missing', 'conflict']) {
			const fetcher = vi
				.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
				.mockResolvedValue(Response.json({ results: [{ index: 0, status }] }))
			await expect(
				recordGoalInterestFact({ row, config, fetcher }),
			).resolves.toBe('unresolved')
			expect(fetcher).toHaveBeenCalledTimes(1)
		}
		const fetcher = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
		await expect(
			recordGoalInterestFact({ row: { ...row, email: null }, config, fetcher }),
		).resolves.toBe('missing-email')
		expect(fetcher).not.toHaveBeenCalled()
	})
	it('directly awaits the enqueue inside an existing after task', async () => {
		const logger = { info: vi.fn() }
		await enqueueGoalInterestFact(row, logger, {
			contactId: 'contact',
			formId: 'form',
			sessionId: 'session',
		})
		expect(mocks.after).not.toHaveBeenCalled()
		expect(mocks.send).toHaveBeenCalledWith(
			expect.objectContaining({ id: `signup-survey-goal-fact:${row.id}` }),
		)
	})

	it('sends the Inngest event after the response and never POSTs to drovr directly', async () => {
		const fetcher = vi.fn()
		vi.stubGlobal('fetch', fetcher)
		mocks.send.mockResolvedValue({ ids: ['x'] })
		scheduleGoalInterestFact(row, { info: vi.fn() })
		expect(mocks.after).toHaveBeenCalledOnce()
		expect(mocks.send).not.toHaveBeenCalled()
		await mocks.after.mock.calls[0]?.[0]()
		expect(fetcher).not.toHaveBeenCalled()
		expect(mocks.send).toHaveBeenCalledWith({
			id: 'survey-goal-fact:response-1',
			name: 'aihero/interest.fact.requested',
			data: {
				email: 'HUMAN@example.test',
				fieldKey: 'survey_goal:response-1',
				expressedAt: '2026-10-28T17:20:00.000Z',
				via: 'survey',
				survey: {
					rowId: 'response-1',
					questionId: GOAL_QUESTION_ID,
					answer: 'team_workflows',
				},
			},
		})
	})
	it('a failed send is logged, never thrown', async () => {
		mocks.send.mockRejectedValue(new Error('down'))
		const logger = { info: vi.fn() }
		scheduleGoalInterestFact(row, logger)
		await expect(mocks.after.mock.calls[0]?.[0]()).resolves.toBeUndefined()
		expect(logger.info).toHaveBeenCalledWith('survey.interest_fact.failed', {
			rowId: 'response-1',
			reason: 'enqueue-failed',
		})
	})
	it('ignores other questions and invalid options; scheduler failure never escapes', () => {
		const logger = { info: vi.fn() }
		scheduleGoalInterestFact({ ...row, questionId: 'unrelated' }, logger)
		scheduleGoalInterestFact({ ...row, answer: 'invalid' }, logger)
		expect(mocks.after).not.toHaveBeenCalled()
		mocks.after.mockImplementationOnce(() => {
			throw new Error('no-context')
		})
		expect(() => scheduleGoalInterestFact(row, logger)).not.toThrow()
		expect(logger.info).toHaveBeenCalledWith('survey.interest_fact.failed', {
			rowId: 'response-1',
			reason: 'schedule-failed',
		})
	})
	it('accepts duplicate acknowledgements but rejects partial ones', async () => {
		const fact = goalInterestFact({ ...row, contactId: 'drovr-contact' })!
		await expect(
			recordInterestFacts({
				facts: [fact],
				config,
				fetcher: vi
					.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
					.mockResolvedValue(
						Response.json({ inserted: 0, duplicates: 1, conflicts: [] }),
					),
			}),
		).resolves.toEqual({ inserted: 0, duplicates: 1, conflicts: 0 })
		await expect(
			recordInterestFacts({
				facts: [fact],
				config,
				fetcher: vi
					.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
					.mockResolvedValue(
						Response.json({ inserted: 0, duplicates: 0, conflicts: [] }),
					),
			}),
		).rejects.toThrow('interest-fact-not-acknowledged')
	})
})

const scopeFacts = (length: number): ScopeInterestFact[] =>
	Array.from({ length }, (_, index) => ({
		contactId: 'drovr-contact',
		at: row.createdAt.toISOString(),
		kind: `survey.answer.inferred.${SCOPE_QUESTION_ID}`,
		role: 'personal',
		sourceId: JSON.stringify(['aihero', 'AI_ContactEvent', `event-${index}`]),
	}))

describe('scope fact write readback', () => {
	it('splits at 500 in source order and sums inserts, duplicates and first-wins conflicts', async () => {
		const facts = scopeFacts(501)
		const fetcher = vi
			.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
			.mockResolvedValueOnce(
				Response.json({
					inserted: 497,
					duplicates: 2,
					conflicts: [facts[0]?.sourceId],
				}),
			)
			.mockResolvedValueOnce(
				Response.json({ inserted: 0, duplicates: 1, conflicts: [] }),
			)
		await expect(
			recordScopeInterestFactBatches({ facts, config, fetcher }),
		).resolves.toEqual({
			batches: 2,
			inserted: 497,
			duplicates: 3,
			conflicts: 1,
			failedBatch: null,
		})
		expect(
			fetcher.mock.calls.map(
				([, init]) => JSON.parse(String(init?.body)).facts,
			),
		).toEqual([facts.slice(0, 500), facts.slice(500)])
	})

	it('stops on the first unacknowledged batch and keeps only the earlier readback', async () => {
		const fetcher = vi
			.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
			.mockResolvedValueOnce(
				Response.json({ inserted: 490, duplicates: 10, conflicts: [] }),
			)
			.mockRejectedValueOnce(new Error('private provider exception'))
		await expect(
			recordScopeInterestFactBatches({
				facts: scopeFacts(1001),
				config,
				fetcher,
			}),
		).resolves.toEqual({
			batches: 1,
			inserted: 490,
			duplicates: 10,
			conflicts: 0,
			failedBatch: 2,
		})
		expect(fetcher).toHaveBeenCalledTimes(2)
	})

	it('rejects conflicts on a source outside the current batch even with first-wins enabled', async () => {
		const fetcher = vi
			.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
			.mockResolvedValueOnce(
				Response.json({
					inserted: 0,
					duplicates: 0,
					conflicts: ['unknown-source'],
				}),
			)
		await expect(
			recordInterestFacts({
				facts: scopeFacts(1),
				config,
				firstWins: true,
				fetcher,
			}),
		).rejects.toThrow('interest-fact-not-acknowledged')
	})
})
