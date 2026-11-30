import { Client } from '@planetscale/database'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GOAL_QUESTION_ID } from '@/lib/subscriber-marketing/survey-interest-facts'

const mocks = vi.hoisted(() => ({
	findContact: vi.fn(),
	findAnswer: vi.fn(),
	values: vi.fn(),
	update: vi.fn(),
	info: vi.fn(),
	schedule: vi.fn(),
}))
vi.mock('@/db/client', () => ({
	db: {
		query: {
			contact: { findFirst: mocks.findContact },
			questionResponse: { findFirst: mocks.findAnswer },
		},
		insert: () => ({ values: mocks.values }),
		update: () => ({ set: () => ({ where: mocks.update }) }),
	},
}))
vi.mock('@/lib/subscriber-marketing/survey-interest-facts-live', () => ({
	scheduleGoalInterestFact: mocks.schedule,
	signupSurveyGoalForwardingEnabled: () => true,
}))
vi.mock('@/server/logger', () => ({ log: { info: mocks.info } }))

import {
	attachSignupSurveyContact,
	saveSignupSurveyAnswer,
} from './answers.server'
import { signupSurveyAnswerId, type SignupSurveyGrant } from './token'

const grant = {
	contactId: 'local-contact',
	formId: 'skills-newsletter',
	source: 'drovr',
	sessionId: 'session-1',
	expiresAt: Date.now() + 60000,
	placement: 'newsletter',
} satisfies SignupSurveyGrant

describe('signup survey writes', () => {
	beforeEach(() => {
		vi.resetAllMocks()
		mocks.info.mockResolvedValue(undefined)
		mocks.findContact.mockResolvedValue({ email: 'reader@example.test' })
	})

	it('counts updated rows from the unwrapped PlanetScale HTTP client', async () => {
		const client = new Client({
			host: 'example.test',
			username: 'test',
			password: 'test',
			fetch: async () => Response.json({ result: { rowsAffected: '2' } }),
		})
		mocks.update.mockResolvedValueOnce(
			await client.connection().execute('UPDATE synthetic SET marker = 1'),
		)
		const link = { step: 1, placement: 'post-closing' } as const
		await attachSignupSurveyContact(
			grant.sessionId,
			grant.contactId,
			undefined,
			undefined,
			link,
		)
		expect(mocks.info).toHaveBeenCalledWith('signup-survey.link.attached', {
			...link,
			contactId: grant.contactId,
			rows: 2,
		})
	})

	it('uses a stable per-session per-step primary key; concurrent writes keep the first answer', async () => {
		const rows = new Map()
		mocks.values.mockImplementation(async (row) => {
			if (rows.has(row.id)) throw new Error('Duplicate entry')
			rows.set(row.id, row)
		})
		mocks.findAnswer.mockImplementation(async () =>
			rows.get(signupSurveyAnswerId(grant.sessionId, 1)),
		)
		const results = await Promise.all([
			saveSignupSurveyAnswer(grant, {
				action: 'answered',
				step: 1,
				role: 'team_workflows',
			}),
			saveSignupSurveyAnswer(grant, {
				action: 'answered',
				step: 1,
				role: 'ai_fundamentals_judgment',
			}),
		])
		expect(results).toEqual(['inserted', 'duplicate'])
		expect(rows.size).toBe(1)
		expect(mocks.schedule).not.toHaveBeenCalled()
		await attachSignupSurveyContact(
			grant.sessionId,
			grant.contactId,
			grant.formId,
		)
		expect(mocks.schedule).toHaveBeenCalledOnce()
		expect(mocks.schedule).toHaveBeenCalledWith(
			expect.objectContaining({
				questionId: GOAL_QUESTION_ID,
				answer: 'team_workflows',
				email: 'reader@example.test',
			}),
			expect.anything(),
			{
				contactId: grant.contactId,
				formId: grant.formId,
				sessionId: grant.sessionId,
			},
		)
		expect([...rows.values()][0]).toMatchObject({
			respondentKey: 'signup-session:session-1',
			surveyId: 'signup-survey-inline',
		})
	})

	it('keeps other, why now and unlock local, even if the write-in is a goal role literal', async () => {
		await saveSignupSurveyAnswer(grant, {
			action: 'answered',
			step: 1,
			role: 'other',
			text: 'team_workflows',
		})
		await saveSignupSurveyAnswer(grant, {
			action: 'answered',
			step: 2,
			text: 'Why now',
		})
		await saveSignupSurveyAnswer(grant, {
			action: 'answered',
			step: 3,
			text: 'What it unlocks',
		})
		expect(mocks.schedule).not.toHaveBeenCalled()
		expect(new Set(mocks.values.mock.calls.map(([row]) => row.id)).size).toBe(3)
	})

	it('persists a Kit goal without scheduling any drovr write', async () => {
		await expect(
			saveSignupSurveyAnswer(
				{
					source: 'kit',
					sessionId: grant.sessionId,
					expiresAt: grant.expiresAt,
					placement: 'newsletter',
				},
				{ action: 'answered', step: 1, role: 'team_workflows' },
			),
		).resolves.toBe('inserted')
		expect(mocks.schedule).not.toHaveBeenCalled()
	})

	it('does not enqueue a stored Q1 if the proof-bearing contact disappears', async () => {
		mocks.findAnswer.mockResolvedValue({
			fields: { role: 'team_workflows' },
			createdAt: new Date(),
		})
		mocks.findContact.mockResolvedValue(undefined)
		await attachSignupSurveyContact(
			grant.sessionId,
			grant.contactId,
			grant.formId,
		)
		expect(mocks.findContact).toHaveBeenCalledOnce()
		expect(mocks.schedule).not.toHaveBeenCalled()
	})
})
