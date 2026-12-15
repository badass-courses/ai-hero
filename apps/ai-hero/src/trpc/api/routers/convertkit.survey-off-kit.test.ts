import { createHash } from 'node:crypto'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Surveys with Kit unreachable: every Kit host refuses, and the Kit provider
 * throws on any use. Answers must still be stored locally and handed to the
 * drovr interest-fact hook, with no Kit subscribe and no Kit field write.
 */

const dialect = new MySqlDialect()

const mocks = vi.hoisted(() => ({
	cookies: new Map<string, string>(),
	identities: new Map<string, string>(),
	contacts: new Map<string, { email: string | null; name: string | null }>(),
	kitCalls: [] as string[],
	kitUp: false,
	kitFetches: [] as string[],
	inserted: [] as Array<Record<string, unknown>>,
	insertFails: false,
	scheduled: [] as Array<{ questionId: string; email: string | null }>,
}))

function whereParams(args: unknown): unknown[] {
	const where = (args as { where?: unknown })?.where
	return dialect.sqlToQuery(where as never).params
}

vi.mock('@/db', () => ({
	db: {
		query: {
			providerIdentity: {
				findFirst: async (args: unknown) => {
					const [provider, externalId] = whereParams(args)
					if (provider !== 'kit') return undefined
					const contactId = mocks.identities.get(String(externalId))
					return contactId ? { contactId } : undefined
				},
			},
			contact: {
				findFirst: async (args: unknown) => {
					const [id] = whereParams(args)
					return mocks.contacts.get(String(id))
				},
			},
			users: { findFirst: async () => undefined },
			contentResource: {
				findFirst: async () => ({ id: 'survey-1' }),
				findMany: async () => [
					{ id: 'question-goal', fields: { slug: 'goal' } },
					{ id: 'question-level', fields: { slug: 'level' } },
				],
			},
		},
		insert: () => ({
			values: async (rows: Array<Record<string, unknown>>) => {
				if (mocks.insertFails) throw new Error('database unavailable')
				mocks.inserted.push(...rows)
			},
		}),
	},
}))

vi.mock('@/coursebuilder/email-list-provider', () => ({
	emailListProvider: new Proxy(
		{},
		{
			get: (_target, property) => () => {
				mocks.kitCalls.push(String(property))
				if (!mocks.kitUp) throw new Error('Kit is unreachable')
				return {
					id: 1234567,
					email_address: 'reader@example.test',
					state: 'active',
					fields: {},
				}
			},
		},
	),
}))

vi.mock('@/lib/subscriber-marketing/survey-interest-facts-live', () => ({
	scheduleGoalInterestFact: (row: {
		questionId: string
		email: string | null
	}) => {
		mocks.scheduled.push({ questionId: row.questionId, email: row.email })
	},
}))

vi.mock('next/headers', () => ({
	cookies: async () => ({
		get: (name: string) => {
			const value = mocks.cookies.get(name)
			return value === undefined ? undefined : { name, value }
		},
	}),
	headers: async () => new Headers(),
}))
vi.mock('@/lib/convertkit', () => ({ getSubscriberFromCookie: vi.fn() }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: vi.fn() }))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { convertkitRouter } from './convertkit'

const KIT_ID = '1234567'

const reader = { id: 'reader', email: 'reader@example.test' }
const validLink = {
	subscriberId: KIT_ID,
	shKit: createHash('sha256').update(reader.email).digest('hex'),
}

function caller(user?: typeof reader) {
	return convertkitRouter.createCaller({
		db: null,
		session: user ? { user } : null,
		ability: null,
		headers: new Headers(),
	} as any)
}

describe('surveys off Kit, with Kit unreachable', () => {
	const realFetch = globalThis.fetch

	beforeEach(() => {
		mocks.cookies.clear()
		mocks.identities.clear()
		mocks.contacts.clear()
		mocks.kitCalls.length = 0
		mocks.kitUp = false
		mocks.kitFetches.length = 0
		mocks.inserted.length = 0
		mocks.insertFails = false
		mocks.scheduled.length = 0
		mocks.identities.set(KIT_ID, 'contact-1')
		mocks.contacts.set('contact-1', {
			email: 'reader@example.test',
			name: 'Reader',
		})
		globalThis.fetch = (async (input: string | URL | Request) => {
			const url = String(input instanceof Request ? input.url : input)
			mocks.kitFetches.push(url)
			throw new TypeError(`fetch failed: ${url} refused`)
		}) as typeof fetch
	})

	afterEach(() => {
		globalThis.fetch = realFetch
		vi.unstubAllEnvs()
	})

	const surveyId = 'ai-coding-readiness'
	const answer = { surveyId, question: 'goal', answer: 'ship-faster' }
	const answers = { surveyId, answers: { goal: 'ship-faster' } }

	it('uses the signed-in account, not a forged cookie or body email', async () => {
		mocks.cookies.set('ck_subscriber', JSON.stringify({
			id: 99, email_address: 'forged@example.test', state: 'active', fields: {},
		}))
		const submission = { ...answers, email: 'forged@example.test' }
		expect(await caller(reader).answerSurveyMultiple(submission)).toEqual({
			success: true, storedInDb: true,
		})
		expect(mocks.inserted).toEqual([expect.objectContaining({
			userId: reader.id, emailListSubscriberId: null,
		})])
		expect(mocks.scheduled).toEqual([{ questionId: 'question-goal', email: reader.email }])
		expect(mocks.kitCalls).toEqual([])
		expect(mocks.kitFetches).toEqual([])
	})

	it('refuses a forged snapshot, a bare ID, and a body email for both writers', async () => {
		mocks.cookies.set('ck_subscriber_id', KIT_ID)
		mocks.cookies.set('ck_subscriber', JSON.stringify({
			id: Number(KIT_ID), email_address: reader.email, state: 'active', fields: {},
		}))
		const submission = { ...answers, email: reader.email }
		expect(await caller().answerSurveyMultiple(submission)).toEqual({
			success: false, storedInDb: false,
		})
		expect(await caller().answerSurvey(answer)).toEqual({
			success: false, storedInDb: false,
		})
		expect(mocks.inserted).toEqual([])
		expect(mocks.scheduled).toEqual([])
		expect(mocks.kitCalls).toEqual([])
	})

	it('accepts a verified broadcast link for both writers with no Kit calls', async () => {
		expect(await caller().answerSurvey({ ...answer, link: validLink })).toEqual({
			success: true, storedInDb: true,
		})
		mocks.cookies.set('ck_subscriber_id', KIT_ID)
		expect(await caller().answerSurveyMultiple({
			...answers, link: { shKit: validLink.shKit },
		})).toEqual({ success: true, storedInDb: true })
		expect(mocks.inserted).toEqual([
			expect.objectContaining({ questionId: 'question-goal', emailListSubscriberId: KIT_ID }),
			expect.objectContaining({ questionId: 'question-goal', emailListSubscriberId: KIT_ID }),
		])
		expect(mocks.scheduled).toEqual([
			{ questionId: 'question-goal', email: reader.email },
			{ questionId: 'question-goal', email: reader.email },
		])
		expect(mocks.kitCalls).toEqual([])
		expect(mocks.kitFetches).toEqual([])
	})

	it('rejects an invalid link and never permits a link to save a checkout response', async () => {
		expect(await caller().answerSurvey({
			...answer, link: { ...validLink, shKit: '0'.repeat(64) },
		})).toEqual({ success: false, storedInDb: false })
		expect(await caller().answerSurvey({
			...answer, surveyId: 'checkout-decision-source', link: validLink,
		})).toEqual({ success: false, storedInDb: false })
		expect(await caller().answerSurveyMultiple({
			...answers, surveyId: 'survey-checkout-decision-source', link: validLink,
		})).toEqual({ success: false, storedInDb: false })
		expect(mocks.inserted).toEqual([])
		expect(mocks.scheduled).toEqual([])
	})

	it('reports storage failure for both authorized writes', async () => {
		mocks.insertFails = true
		expect(await caller(reader).answerSurveyMultiple(answers)).toEqual({
			success: false, storedInDb: false,
		})
		expect(await caller(reader).answerSurvey(answer)).toEqual({
			success: false, storedInDb: false,
		})
		expect(mocks.inserted).toEqual([])
		expect(mocks.scheduled).toEqual([])
	})
})
