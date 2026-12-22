import { createMongoAbility, type AnyMongoAbility } from '@casl/ability'
import type { SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	findMany: vi.fn(),
	findFirst: vi.fn(),
	transaction: vi.fn(),
	update: vi.fn(),
	set: vi.fn(),
	insert: vi.fn(),
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock('next/cache', () => ({
	revalidatePath: vi.fn(),
	revalidateTag: vi.fn(),
	unstable_cache: (fn: unknown) => fn,
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {},
	rawCourseBuilderAdapter: {},
	db: {
		query: {
			contentResource: { findMany: mocks.findMany, findFirst: mocks.findFirst },
			contentResourceResource: { findFirst: vi.fn() },
		},
		transaction: mocks.transaction,
		update: mocks.update,
		insert: mocks.insert,
	},
}))

import { requireContentUpdate } from './content-edit-guard'
import {
	addResourceToTutorial,
	batchUpdateResourcePositions,
	updateResourcePosition,
	updateResourcePositions,
} from './tutorials-query'
import { addResourceToWorkshop } from './workshops-query'

const contributor = (id: string) =>
	createMongoAbility([
		{ action: 'manage', subject: 'Content', conditions: { createdById: id } },
	])
const as = (ability: AnyMongoAbility | null) =>
	mocks.session.mockResolvedValue(
		ability
			? { session: { user: { id: 'u1' } }, ability }
			: { session: null, ability: createMongoAbility([]) },
	)

const theirs = { id: 'workshop-theirs', type: 'workshop', createdById: 'other' }
const mine = { id: 'workshop-mine', type: 'workshop', createdById: 'u1' }
const lesson = { id: 'lesson-1', type: 'lesson', createdById: 'other' }
const ownedLesson = { id: 'lesson-2', type: 'lesson', createdById: 'u1' }
const dialect = new MySqlDialect()

const unlock = [
	{
		resourceId: 'lesson-1',
		resourceOfId: theirs.id,
		currentParentResourceId: theirs.id,
		position: 0,
		metadata: { tier: 'free' },
	},
]

const ownedParent = {
	resourceId: lesson.id,
	resourceOfId: mine.id,
	currentParentResourceId: mine.id,
	position: 1,
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.transaction.mockImplementation(async (run) =>
		run({ update: mocks.update }),
	)
	mocks.findMany.mockImplementation(async ({ where }: { where: SQL }) => {
		const { params } = dialect.sqlToQuery(where)
		return [theirs, mine, lesson, ownedLesson].filter(({ id }) =>
			params.includes(id),
		)
	})
	mocks.set.mockReturnValue({ where: async () => undefined })
	mocks.update.mockReturnValue({ set: mocks.set })
})

describe('reorder and reparent server actions', () => {
	it.each([
		['anonymous', null],
		['a learner', createMongoAbility([{ action: 'read', subject: 'Content' }])],
		['a contributor on someone else’s workshop', contributor('u1')],
	])('refuse %s before writing', async (_name, ability) => {
		as(ability)
		await expect(batchUpdateResourcePositions(unlock)).rejects.toThrow(
			'Unauthorized',
		)
		await expect(
			updateResourcePositions([
				{
					currentParentResourceId: theirs.id,
					parentResourceId: theirs.id,
					resourceId: 'lesson-1',
					position: 0,
				},
			]),
		).rejects.toThrow('Unauthorized')
		await expect(
			updateResourcePosition({
				currentParentResourceId: theirs.id,
				parentResourceId: theirs.id,
				resourceId: 'lesson-1',
				position: 0,
				metadata: { tier: 'free' },
			}),
		).rejects.toThrow('Unauthorized')
		expect(mocks.transaction).not.toHaveBeenCalled()
		expect(mocks.update).not.toHaveBeenCalled()
	})

	it('refuses adding to a tutorial the caller cannot edit', async () => {
		as(contributor('u1'))
		mocks.findFirst.mockResolvedValue({ ...theirs, resources: [] })
		await expect(
			addResourceToTutorial({
				resource: { id: 'lesson-1' } as any,
				tutorialId: theirs.id,
			}),
		).rejects.toThrow('Unauthorized')
		expect(mocks.insert).not.toHaveBeenCalled()
	})

	it('requires update permission on every child before saving any batch entry', async () => {
		as(contributor('u1'))
		await expect(
			batchUpdateResourcePositions([
				{ ...ownedParent, resourceId: ownedLesson.id },
				{ ...ownedParent, metadata: { tier: 'free' } },
			]),
		).rejects.toThrow('Unauthorized')
		expect(mocks.transaction).not.toHaveBeenCalled()
	})

	it('requires update permission on the child for a single tier edit', async () => {
		as(contributor('u1'))
		await expect(
			updateResourcePosition({
				...ownedParent,
				parentResourceId: mine.id,
				metadata: { tier: 'free' },
			}),
		).rejects.toThrow('Unauthorized')
		expect(mocks.update).not.toHaveBeenCalled()
	})

	it.each([
		{ tier: 'standard', extra: true },
		{ tier: 'unknown' },
	])('rejects invalid edge metadata on both position actions: %j', async (metadata) => {
		as(createMongoAbility([{ action: 'manage', subject: 'all' }]))
		await expect(
			batchUpdateResourcePositions([
				{ ...ownedParent, resourceId: ownedLesson.id },
				{ ...ownedParent, metadata },
			]),
		).rejects.toBeInstanceOf(ZodError)
		await expect(
			updateResourcePosition({
				...ownedParent,
				parentResourceId: mine.id,
				metadata,
			}),
		).rejects.toBeInstanceOf(ZodError)
		expect(mocks.transaction).not.toHaveBeenCalled()
		expect(mocks.update).not.toHaveBeenCalled()
	})

	it('lets a contributor reorder an owned child without replacing metadata', async () => {
		as(contributor('u1'))
		await batchUpdateResourcePositions([
			{ ...ownedParent, resourceId: ownedLesson.id },
		])
		expect(mocks.set).toHaveBeenCalledWith({
			position: ownedParent.position,
			resourceOfId: mine.id,
			metadata: undefined,
		})
	})

	it('lets an admin reorder and change tiers across owners', async () => {
		as(createMongoAbility([{ action: 'manage', subject: 'all' }]))
		await batchUpdateResourcePositions(unlock)
		await updateResourcePosition({
			...ownedParent,
			parentResourceId: mine.id,
			metadata: { tier: 'vip' },
		})
		expect(mocks.set).toHaveBeenNthCalledWith(1, {
			position: 0,
			resourceOfId: theirs.id,
			metadata: { tier: 'free' },
		})
		expect(mocks.set).toHaveBeenNthCalledWith(2, {
			position: ownedParent.position,
			resourceOfId: mine.id,
			metadata: { tier: 'vip' },
		})
	})
})

describe('adding a resource to a parent', () => {
	const tutorial = { id: 'tutorial-mine', type: 'tutorial', createdById: 'u1' }
	const add = {
		tutorial: (parentId: string, id: string) =>
			addResourceToTutorial({
				tutorialId: parentId,
				resource: { id } as any,
			}),
		workshop: (parentId: string, id: string) =>
			addResourceToWorkshop({
				workshopId: parentId,
				resource: { id } as any,
			}),
	}
	const values = vi.fn(async (_row: unknown) => undefined)

	beforeEach(() => {
		mocks.insert.mockReturnValue({ values })
		const rows = [theirs, mine, lesson, ownedLesson, tutorial]
		mocks.findMany.mockImplementation(async ({ where }: { where: SQL }) => {
			const { params } = dialect.sqlToQuery(where)
			return rows.filter(({ id }) => params.includes(id))
		})
		// Matches the way MySQL would: every bound value has to equal the row's.
		mocks.findFirst.mockImplementation(async ({ where }: { where: SQL }) => {
			const { sql, params } = dialect.sqlToQuery(where)
			expect(sql).not.toMatch(/ like /i)
			const row = rows.find(
				({ id, type }) => params.includes(id) && params.includes(type),
			)
			return row && { ...row, resources: [] }
		})
	})

	it.each([
		['tutorial', tutorial.id],
		['workshop', mine.id],
	] as const)(
		'refuses a foreign child on an owned %s and accepts an owned one',
		async (kind, parentId) => {
			as(contributor('u1'))
			await expect(add[kind](parentId, lesson.id)).rejects.toThrow(
				'Unauthorized',
			)
			expect(mocks.insert).not.toHaveBeenCalled()
			await add[kind](parentId, ownedLesson.id)
			expect(values).toHaveBeenCalledWith({
				resourceOfId: parentId,
				resourceId: ownedLesson.id,
				position: 0,
			})
		},
	)

	it('refuses an owned child on a foreign workshop, signed in or not', async () => {
		for (const ability of [contributor('u1'), null]) {
			as(ability)
			await expect(add.workshop(theirs.id, ownedLesson.id)).rejects.toThrow(
				'Unauthorized',
			)
		}
		expect(mocks.insert).not.toHaveBeenCalled()
	})

	it('does not resolve a partial id or a parent of another type', async () => {
		as(createMongoAbility([{ action: 'manage', subject: 'all' }]))
		await expect(add.workshop('mine', ownedLesson.id)).rejects.toThrow()
		await expect(add.workshop(tutorial.id, ownedLesson.id)).rejects.toThrow(
			'not found',
		)
		await expect(add.tutorial(mine.id, ownedLesson.id)).rejects.toThrow(
			'not found',
		)
		expect(mocks.insert).not.toHaveBeenCalled()
	})
})

describe('requireContentUpdate', () => {
	it('refuses an id that does not resolve to a resource', async () => {
		as(createMongoAbility([{ action: 'manage', subject: 'all' }]))
		mocks.findMany.mockResolvedValue([])
		await expect(requireContentUpdate(['missing'])).rejects.toThrow(
			'Unauthorized',
		)
	})
})
