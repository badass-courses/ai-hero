import { createAppAbility } from '@/ability'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(),
}))

vi.mock('@/db', () => ({
	db: { query: { contentResource: { findFirst: mocks.findFirst } } },
	courseBuilderAdapter: {},
}))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/lib/typesense-query', () => ({ upsertPostToTypeSense: vi.fn() }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: vi.fn() }))
vi.mock('@/server/logger', () => ({
	log: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('@upstash/redis', () => ({
	Redis: {
		fromEnv: () => ({ get: vi.fn().mockResolvedValue(null), set: vi.fn() }),
	},
}))

import { log } from '@/server/logger'

import { getExerciseSolution, getLesson } from './lesson-read-query'

const now = new Date()

function lesson(resources: unknown[]) {
	return {
		id: 'lesson-1',
		type: 'lesson',
		createdById: 'user-1',
		createdAt: now,
		updatedAt: now,
		deletedAt: null,
		organizationId: null,
		createdByOrganizationMembershipId: null,
		fields: { slug: 'lesson-1', title: 'Lesson', state: 'published', visibility: 'public' },
		resources,
	}
}

beforeEach(() => {
	vi.resetAllMocks()
})

describe('getExerciseSolution', () => {
	it('only returns an unpublished solution to an editor of that solution', async () => {
		const parent = lesson([
			{
				resourceId: 'solution-1',
				resourceOfId: 'lesson-1',
				position: 0,
				metadata: {},
				createdAt: now,
				updatedAt: now,
				deletedAt: null,
				resource: { id: 'solution-1', type: 'solution' },
			},
		])
		const solution = {
			...lesson([]),
			id: 'solution-1',
			type: 'solution',
			fields: {
				title: 'Solution',
				slug: 'solution-1',
				body: 'Draft',
				state: 'draft',
			},
		}
		const learner = createAppAbility([{ action: 'read', subject: 'Content' }])
		const editor = createAppAbility([
			{
				action: 'update',
				subject: 'Content',
				conditions: { createdById: 'user-1' },
			},
		])
		mocks.findFirst
			.mockResolvedValueOnce(parent)
			.mockResolvedValueOnce(solution)
			.mockResolvedValueOnce(parent)
			.mockResolvedValueOnce(solution)

		await expect(getExerciseSolution(parent.id, learner)).resolves.toBeNull()
		await expect(getExerciseSolution(parent.id, editor)).resolves.toMatchObject(
			{
				solution: { id: solution.id, fields: { state: 'draft' } },
			},
		)
		const dialect = new MySqlDialect()
		const queries = mocks.findFirst.mock.calls.map(([options]) =>
			dialect.sqlToQuery(options.where),
		)
		expect(queries.map(({ params }) => params[0])).toEqual([
			parent.id, solution.id, parent.id, solution.id,
		])
		for (const { sql } of queries) expect(sql).not.toMatch(/JSON_EXTRACT|like/i)
	})

	it('is null for a lesson without a solution, so the page can 404', async () => {
		mocks.findFirst.mockResolvedValue(
			lesson([
				{
					resourceId: 'video-1',
					resourceOfId: 'lesson-1',
					position: 0,
					metadata: {},
					createdAt: now,
					updatedAt: now,
					deletedAt: null,
					resource: { id: 'video-1', type: 'videoResource' },
				},
			]),
		)

		await expect(getExerciseSolution('lesson-1')).resolves.toBeNull()
		expect(mocks.findFirst).toHaveBeenCalledOnce()
	})
})

describe('getLesson', () => {
	it('is null without an error log when no row matches', async () => {
		mocks.findFirst.mockResolvedValue(undefined)

		await expect(getLesson('some-section-id')).resolves.toBeNull()
		expect(log.error).not.toHaveBeenCalled()
	})

	it('still logs lesson.parse.error for a malformed row', async () => {
		mocks.findFirst.mockResolvedValue({ id: 'lesson-1', type: 'lesson' })

		await expect(getLesson('lesson-1')).resolves.toBeNull()
		expect(log.error).toHaveBeenCalledWith(
			'lesson.parse.error',
			expect.objectContaining({ source: 'getLesson' }),
		)
	})
})
