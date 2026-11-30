import { randomUUID } from 'node:crypto'
import { preserveQueryResultShape } from '@/db/mysql-query-client'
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
		pool = preserveQueryResultShape(createPool(url!))
	})

	afterAll(async () => {
		await pool?.end()
	})

	it('reuses a drovr contact, never provisions a new Kit contact or event, and saves the first answer only', async () => {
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
		expect(newId).toBeUndefined()
		expect(
			await repo.findProviderIdentity('kit', `kit-new-${key}`),
		).toBeUndefined()
		expect(dispatch).not.toHaveBeenCalled()
		const [people] = await pool.execute<RowDataPacket[]>(
			'SELECT id FROM AI_Contact WHERE email IN (?, ?)',
			[knownEmail, newEmail],
		)
		expect(people.map(({ id }) => id)).toEqual([reusedId])
		const [events] = await pool.execute<RowDataPacket[]>(
			'SELECT id FROM AI_ContactEvent WHERE contactId IN (?, ?)',
			[reusedId ?? '', 'unused-contact'],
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
			placement: 'newsletter' as const,
		}
		await expect(
			saveSignupSurveyAnswer(grant, {
				action: 'answered',
				step: 2,
				text: 'first',
			}),
		).resolves.toBe('inserted')
		await expect(
			saveSignupSurveyAnswer(grant, {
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

	it('attaches prior answers for only the matching inline session and preserves their JSON', async () => {
		const { attachSignupSurveyContact } = await import('./answers.server')
		const { log } = await import('@/server/logger')
		const info = vi.spyOn(log, 'info').mockResolvedValue(undefined)
		const { issueSignupSurveyToken } = await import('./token')
		const { SIGNUP_SURVEY_ID } = await import('./contract')
		const secret = 'synthetic-only'
		const { sessionId } = issueSignupSurveyToken({ secret, source: 'kit' })
		const other = issueSignupSurveyToken({ secret, source: 'kit' }).sessionId
		const { db } = await import('@/db/client')
		const { questionResponse } = await import('@/db/schema')
		const { inArray } = await import('drizzle-orm')
		const rowIds = [randomUUID(), randomUUID(), randomUUID()]
		await db.insert(questionResponse).values(
			rowIds.map((id, i) => ({
				id,
				surveyId: i === 2 ? 'signup-survey-control' : SIGNUP_SURVEY_ID,
				questionId: 'synthetic-attach',
				respondentKey: `signup-session:${i === 1 ? other : sessionId}`,
				surveySessionId: i === 1 ? other : sessionId,
				fields: { answer: 'synthetic' },
			})),
		)
		try {
			const link = { step: 1, placement: 'list-closing' } as const
			await attachSignupSurveyContact(
				sessionId,
				'synthetic-contact',
				undefined,
				undefined,
				link,
			)
			await attachSignupSurveyContact(
				sessionId,
				'synthetic-contact',
				undefined,
				undefined,
				link,
			)
			expect(info.mock.calls).toEqual([
				[
					'signup-survey.link.attached',
					{ ...link, contactId: 'synthetic-contact', rows: 1 },
				],
			])
			const rows = await db
				.select()
				.from(questionResponse)
				.where(inArray(questionResponse.id, rowIds))
			expect(rows.find((row) => row.id === rowIds[0])?.fields).toEqual({
				answer: 'synthetic',
				verifiedContactId: 'synthetic-contact',
			})
			for (const id of rowIds.slice(1))
				expect(rows.find((row) => row.id === id)?.fields).toEqual({
					answer: 'synthetic',
				})
		} finally {
			info.mockRestore()
			await db
				.delete(questionResponse)
				.where(inArray(questionResponse.id, rowIds))
		}
	})

	it('excludes inline responses from revenue cohorts, timing, and answer breakdown even with a user ID', async () => {
		const { db } = await import('@/db/client')
		const { contentResource, purchases, users } = await import('@/db/schema')
		const { getTableName } = await import('drizzle-orm')
		const resourceTable = getTableName(contentResource)
		const purchaseTable = getTableName(purchases)
		const userTable = getTableName(users)
		await pool.query(
			`CREATE TABLE IF NOT EXISTS ?? (id varchar(255) PRIMARY KEY, type varchar(255), fields json)`,
			[resourceTable],
		)
		await pool.query(
			`CREATE TABLE IF NOT EXISTS ?? (id varchar(255) PRIMARY KEY, email varchar(255))`,
			[userTable],
		)
		await pool.query(
			`CREATE TABLE IF NOT EXISTS ?? (id varchar(255) PRIMARY KEY, userId varchar(255), totalAmount decimal(10,2), status varchar(32), createdAt datetime)`,
			[purchaseTable],
		)
		vi.doMock('@/db', () => ({ db }))
		const { getSurveyRevenueCorrelation } =
			await import('@/lib/analytics/providers/derived')
		const base = await getSurveyRevenueCorrelation('all', 100)
		const key = randomUUID()
		const regular = `reader-${key}`
		const inlineOnly = `inline-${key}`
		const publicQuestion = `public-${key}`
		const privateQuestion = `private-${key}`
		const purchaseAt = new Date()
		try {
			await pool.query('INSERT INTO ?? (id) VALUES (?), (?)', [
				userTable,
				regular,
				inlineOnly,
			])
			await pool.query(
				'INSERT INTO ?? (id, userId, totalAmount, status, createdAt) VALUES (?, ?, 12, ?, ?), (?, ?, 25, ?, ?)',
				[
					purchaseTable,
					regular,
					regular,
					'Valid',
					purchaseAt,
					inlineOnly,
					inlineOnly,
					'Valid',
					purchaseAt,
				],
			)
			const insert = (
				id: string,
				surveyId: string,
				questionId: string,
				userId: string,
				seconds: number,
			) =>
				pool.execute(
					'INSERT INTO AI_QuestionResponse (id, surveyId, questionId, userId, surveySessionId, fields, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
					[
						id,
						surveyId,
						questionId,
						userId,
						key,
						JSON.stringify({ answer: 'synthetic' }),
						new Date(purchaseAt.getTime() + seconds * 1000),
						purchaseAt,
					],
				)
			await insert(regular, key, publicQuestion, regular, 60)
			await insert(
				`hidden-${key}`,
				'signup-survey-inline',
				privateQuestion,
				regular,
				-60,
			)
			await insert(
				inlineOnly,
				'signup-survey-inline',
				privateQuestion,
				inlineOnly,
				-60,
			)
			const result = await getSurveyRevenueCorrelation('all', 100)
			expect(result.totalRespondents).toBe(Number(base.totalRespondents) + 1)
			expect(result.respondentsWhoPurchased).toBe(
				Number(base.respondentsWhoPurchased) + 1,
			)
			expect(result.totalRevenueFromRespondents).toBe(
				Number(base.totalRevenueFromRespondents) + 12,
			)
			expect(result.prePurchaseRespondents).toBe(base.prePurchaseRespondents)
			expect(result.postPurchaseRespondents).toBe(
				Number(base.postPurchaseRespondents) + 1,
			)
			expect(result.byQuestion).toContainEqual(
				expect.objectContaining({
					questionId: publicQuestion,
					postPurchaseCount: 1,
				}),
			)
			expect(result.byQuestion).not.toContainEqual(
				expect.objectContaining({ questionId: privateQuestion }),
			)
		} finally {
			await pool.execute(
				'DELETE FROM AI_QuestionResponse WHERE surveySessionId = ?',
				[key],
			)
			await pool.query('DELETE FROM ?? WHERE id IN (?, ?)', [
				purchaseTable,
				regular,
				inlineOnly,
			])
			await pool.query('DELETE FROM ?? WHERE id IN (?, ?)', [
				userTable,
				regular,
				inlineOnly,
			])
		}
	})

	it('uses the real registered survey provider for counts, dedupe and pagination', async () => {
		const { db } = await import('@/db/client')
		const { getTableName } = await import('drizzle-orm')
		const { contentResource, contentResourceResource, users } =
			await import('@/db/schema')
		const cr = getTableName(contentResource)
		const rel = getTableName(contentResourceResource)
		const user = getTableName(users)
		// Only the columns read by the shared provider are needed here.
		await pool.query(
			`CREATE TABLE IF NOT EXISTS ?? (id varchar(255) PRIMARY KEY, type varchar(255), fields json)`,
			[cr],
		)
		await pool.query(
			`CREATE TABLE IF NOT EXISTS ?? (resourceOfId varchar(255), resourceId varchar(255))`,
			[rel],
		)
		await pool.query(
			`CREATE TABLE IF NOT EXISTS ?? (id varchar(255) PRIMARY KEY, email varchar(255))`,
			[user],
		)
		vi.doMock('@/db', () => ({ db }))
		const provider = (await import('@/lib/analytics/providers/survey')).default
		const base = await provider.getSurveySummary('all')
		const key = randomUUID()
		const survey = `registered-${key}`
		const question = `question-${key}`
		const recent = new Date()
		// Distinct per-test times isolate these explicitly ordered rows from
		// the older integration fixture's response and from one another.
		const when = (seconds: number) =>
			new Date(recent.getTime() + seconds * 1000)
		try {
			await pool.query(
				'INSERT INTO ?? (id, type, fields) VALUES (?, ?, ?), (?, ?, ?)',
				[
					cr,
					survey,
					'survey',
					JSON.stringify({ title: 'Fixture survey' }),
					question,
					'question',
					JSON.stringify({ question: 'Fixture question' }),
				],
			)
			const insert = (
				id: string,
				surveyId: string,
				respondentKey: string | null,
				session: string,
				answer: string,
				at: Date,
			) =>
				pool.execute(
					'INSERT INTO AI_QuestionResponse (id, surveyId, questionId, respondentKey, surveySessionId, fields, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
					[
						id,
						surveyId,
						question,
						respondentKey,
						session,
						JSON.stringify({ answer }),
						at,
						at,
					],
				)
			// Legacy null respondent keys dedupe via surveySessionId.
			await insert(`older-${key}`, survey, null, key, 'old', when(1))
			await insert(
				`other-${key}`,
				survey,
				`person-${key}`,
				key,
				'other',
				when(2),
			)
			await insert(`newer-${key}`, survey, null, key, 'new', when(3))
			await insert(
				`hidden-${key}`,
				'signup-survey-inline',
				`signup-session:${key}`,
				key,
				'private',
				when(4),
			)
			await pool.execute(
				"UPDATE AI_QuestionResponse SET fields = JSON_SET(fields, '$.verifiedContactId', ?) WHERE id = ?",
				['proved-fixture-contact', `hidden-${key}`],
			)
			const { getProductSurveyRevenueCorrelation } =
				await import('@/lib/analytics/providers/derived')
			expect(
				await getProductSurveyRevenueCorrelation('all', 20, {
					surveyId: 'signup-survey-inline',
					questionId: question,
				}),
			).toMatchObject({ totalResponses: 0, uniqueRespondents: 0 })
			expect(
				await getProductSurveyRevenueCorrelation('all', 20, {
					surveyId: survey,
				}),
			).toMatchObject({ uniqueRespondents: 2 })
			const summary = await provider.getSurveySummary('all')
			expect(summary).toMatchObject({
				totalSurveys: base.totalSurveys + 1,
				totalResponses: base.totalResponses + 2,
				uniqueRespondents: base.uniqueRespondents + 2,
			})
			expect(await provider.getSurveyList('all')).toContainEqual(
				expect.objectContaining({
					surveyId: survey,
					responses: 2,
					uniqueRespondents: 2,
				}),
			)
			expect(await provider.getSurveyResponses('all', 1, 0)).toEqual([
				expect.objectContaining({ responseId: `newer-${key}`, answer: 'new' }),
			])
			expect(await provider.getSurveyResponses('all', 1, 1)).toEqual([
				expect.objectContaining({
					responseId: `other-${key}`,
					answer: 'other',
				}),
			])
		} finally {
			await pool.execute(
				'DELETE FROM AI_QuestionResponse WHERE surveySessionId = ?',
				[key],
			)
			await pool.query('DELETE FROM ?? WHERE id IN (?, ?)', [
				cr,
				survey,
				question,
			])
			vi.doUnmock('@/db')
		}
	})
})
