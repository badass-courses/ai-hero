import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/mysql2'
import { createPool, type Pool, type RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const dispatch = vi.hoisted(() => vi.fn())
vi.mock('@/lib/subscriber-marketing/drovr-shadow-dispatch', () => ({
	dispatchDrovrShadowFactSafely: dispatch,
	dispatchDrovrShadowFactAwaited: dispatch,
}))
vi.mock('@/lib/subscriber-marketing/survey-interest-facts-live', () => ({
	scheduleGoalInterestFact: vi.fn(),
}))
vi.mock('@/db/client', async () => ({
	db: drizzle(pool, { schema: await import('@/db/schema'), mode: 'default' }),
}))

const url = process.env.SIGNUP_SURVEY_MYSQL_URL
let pool: Pool

describe.skipIf(!url)('signup survey on MySQL 8.4', () => {
	beforeAll(async () => {
		const target = new URL(url!)
		if (
			target.protocol !== 'mysql:' ||
			!['127.0.0.1', 'localhost'].includes(target.hostname) ||
			target.pathname !== '/signup_survey_test'
		) {
			throw new Error('Use an isolated loopback signup_survey_test database')
		}
		pool = createPool(url!)
	})

	afterAll(async () => {
		await pool?.end()
	})

	it('reuses a drovr contact, provisions a new Kit contact without birth, writes no ContactEvent, and saves the first answer only', async () => {
		const { db } = await import('@/db/client')
		const { DrizzleCaptureMarketingRepository } =
			await import('@/lib/subscriber-marketing/drizzle-capture-repository')
		const { resolveSignupSurveyKitContact } = await import('./offer.server')
		const { saveSignupSurveyAnswer } = await import('./answers.server')
		const { issueSignupSurveyToken } = await import('./token')
		const { emailEquivalenceKey } =
			await import('@/lib/subscriber-marketing/contact-email-equivalence')
		const repo = new DrizzleCaptureMarketingRepository(db)
		const key = randomUUID()
		const knownEmail = `existing-${key}@example.test`
		const newEmail = `new-${key}@example.test`
		const now = new Date().toISOString()
		const drovr = await repo.createContactAndProviderIdentity(
			{
				email: knownEmail,
				lifecycle: 'new',
				isProvisional: true,
				createdAt: now,
				updatedAt: now,
			},
			{
				provider: 'ai-hero',
				externalId: `doi-email:${emailEquivalenceKey(knownEmail)}`,
				evidence: { source: 'ai-hero', strength: 'medium' },
				createdAt: now,
				updatedAt: now,
			},
			{ suppressBirthDelivery: true },
		)
		dispatch.mockClear()
		const reusedId = await resolveSignupSurveyKitContact({
			id: `kit-known-${key}`,
			email_address: knownEmail,
		})
		expect(reusedId).toBe(drovr.contact.id)
		expect(
			await repo.findProviderIdentity('kit', `kit-known-${key}`),
		).toBeUndefined()
		const newId = await resolveSignupSurveyKitContact({
			id: `kit-new-${key}`,
			email_address: newEmail,
		})
		if (!newId) throw new Error('Kit contact did not resolve')
		expect(newId).not.toBe(reusedId)
		expect(dispatch).not.toHaveBeenCalled()
		const [people] = await pool.execute<RowDataPacket[]>(
			'SELECT id FROM AI_Contact WHERE email IN (?, ?)',
			[knownEmail, newEmail],
		)
		expect(new Set(people.map((row) => row.id))).toEqual(
			new Set([reusedId, newId]),
		)
		expect(people).toHaveLength(2)
		const [events] = await pool.execute<RowDataPacket[]>(
			'SELECT id FROM AI_ContactEvent WHERE contactId IN (?, ?)',
			[reusedId ?? '', newId],
		)
		expect(events).toEqual([])

		const { sessionId } = issueSignupSurveyToken({
			secret: 'test',
			source: 'kit',
		})
		const grant = {
			sessionId,
			source: 'kit' as const,
			expiresAt: Date.now() + 60_000,
		}
		await expect(
			saveSignupSurveyAnswer(grant, newId, {
				action: 'answered',
				step: 2,
				text: 'first',
			}),
		).resolves.toBe('inserted')
		await expect(
			saveSignupSurveyAnswer(grant, newId, {
				action: 'answered',
				step: 2,
				text: 'second',
			}),
		).resolves.toBe('duplicate')
		const [rows] = await pool.execute<RowDataPacket[]>(
			'SELECT respondentKey, fields, userId, emailListSubscriberId FROM AI_QuestionResponse WHERE surveyId = ? AND surveySessionId = ?',
			['signup-survey-inline', sessionId],
		)
		const { responsesForRegisteredSurveyAnalytics } =
			await import('./answer-visibility.server')
		const { inArray } = await import('drizzle-orm')
		const { signupSurveyAnswerId } = await import('./token')
		await pool.execute(
			'INSERT INTO AI_QuestionResponse (id, surveyId, questionId) VALUES (?, ?, ?)',
			[key, 'registered-survey', 'question'],
		)
		const registered = responsesForRegisteredSurveyAnalytics()
		const result = await db
			.select({ id: registered.id })
			.from(registered)
			.where(inArray(registered.id, [key, signupSurveyAnswerId(sessionId, 2)]))
		expect(result).toEqual([{ id: key }])
		expect(rows).toEqual([
			{
				respondentKey: `signup-session:${sessionId}`,
				fields: { answer: 'first' },
				userId: null,
				emailListSubscriberId: null,
			},
		])
	})
})
