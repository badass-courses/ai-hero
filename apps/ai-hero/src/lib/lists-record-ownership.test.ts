import { createMongoAbility, type AnyMongoAbility } from '@casl/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'

// addPostToList and removePostFromList must check the list record, not just
// the type: contributor rules are createdById-conditioned (sec-034).

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	findFirst: vi.fn(),
	txFindFirst: vi.fn(),
	readEdge: vi.fn(),
	insert: vi.fn(),
	del: vi.fn(),
	write: vi.fn(),
	index: vi.fn(),
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: { updateContentResourceFields: mocks.write },
	db: {
		query: { contentResource: { findFirst: mocks.findFirst } },
		insert: mocks.insert,
		delete: mocks.del,
		transaction: vi.fn(),
	},
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('./posts-query', () => ({ updatePost: vi.fn() }))
vi.mock('./typesense-query', () => ({
	deletePostInTypeSense: vi.fn(),
	upsertPostToTypeSense: mocks.index,
}))
vi.mock('next/cache', () => ({
	revalidatePath: vi.fn(),
	revalidateTag: vi.fn(),
	unstable_cache: (fn: unknown) => fn,
}))

import {
	addPostToList,
	removePostFromList,
	updateList,
	updateListItemFields,
} from './lists-query'
import { ListUpdateSchema } from './lists'

const contributor = createMongoAbility([
	{ action: 'manage', subject: 'Content', conditions: { createdById: 'u1' } },
])
const as = (ability: AnyMongoAbility) =>
	mocks.session.mockResolvedValue({ session: { user: { id: 'u1' } }, ability })

const othersList = {
	id: 'list_1',
	type: 'list',
	createdById: 'someone-else',
	createdAt: null,
	updatedAt: null,
	deletedAt: null,
	organizationId: null,
	createdByOrganizationMembershipId: null,
	resources: [],
}
const myList = { ...othersList, createdById: 'u1' }
const lesson = { id: 'lesson_1', type: 'lesson', createdById: 'someone-else' }
const tx = {
	query: {
		contentResource: { findFirst: mocks.txFindFirst },
		contentResourceResource: { findFirst: mocks.readEdge },
	},
	insert: mocks.insert,
} as any

beforeEach(() => {
	vi.clearAllMocks()
	mocks.findFirst.mockReset().mockResolvedValue(othersList)
	mocks.txFindFirst.mockReset().mockResolvedValue(othersList)
})

describe('updateList action and record permissions', () => {
	const fields = { title: 'Fixture list', slug: 'fixture' }
	const input = ListUpdateSchema.parse({ id: othersList.id, fields, resources: [] })
	const review = createMongoAbility([{ action: 'read', subject: 'Content' }])
	const contribute = createMongoAbility([
		...contributor.rules,
		{ action: 'create', subject: 'Content' },
	])

	beforeEach(() => {
		mocks.findFirst.mockResolvedValue({ ...othersList, fields })
	})

	it.each([
		['reviewer', review, 'read'],
		['contributor', contribute, 'create'],
	] as const)('refuses a non-editor verb from a %s before any write', async (_role, ability, action) => {
		as(ability)
		await expect(
			Reflect.apply(updateList, undefined, [input, action, false]),
		).rejects.toThrow('Invalid list action')
		expect(mocks.findFirst).not.toHaveBeenCalled()
		expect(mocks.write).not.toHaveBeenCalled()
	})

	it.each([
		review,
		contribute,
		createMongoAbility([{ action: 'save', subject: 'Content' }]),
	])('requires record update permission as well as a valid action', async (ability) => {
		as(ability)
		await expect(updateList(input, 'save', false)).rejects.toThrow('Unauthorized')
		expect(mocks.write).not.toHaveBeenCalled()
		expect(mocks.index).not.toHaveBeenCalled()
	})

	it('allows an owning contributor to save', async () => {
		as(contribute)
		mocks.findFirst.mockResolvedValue({ ...othersList, createdById: 'u1', fields })
		await updateList(input, 'save', false)
		expect(mocks.write).toHaveBeenCalledOnce()
	})

	it('allows an admin to save another owner’s list', async () => {
		as(createMongoAbility([{ action: 'manage', subject: 'all' }]))
		await updateList(input, 'save', false)
		expect(mocks.write).toHaveBeenCalledOnce()
	})
})

describe('list item field edits', () => {
	const item = {
		id: 'section_1',
		type: 'section',
		createdById: 'u1',
		deletedAt: null,
		fields: { title: 'Section' },
	}
	const fields = { description: 'Updated description' }
	const member = {
		resourceId: item.id,
		deletedAt: null,
		resource: { type: 'section', deletedAt: null, resources: [] },
	}

	it.each([
		{ listOwner: 'someone-else', itemOwner: 'u1' },
		{ listOwner: 'u1', itemOwner: 'someone-else' },
	])(
		'requires update permission on both records ($listOwner list, $itemOwner item)',
		async ({ listOwner, itemOwner }) => {
			as(contributor)
			mocks.findFirst
				.mockResolvedValueOnce({ ...item, createdById: itemOwner })
				.mockResolvedValueOnce({
					...othersList,
					createdById: listOwner,
					resources: [member],
				})

			await expect(
				updateListItemFields(item.id, fields, othersList.id),
			).rejects.toThrow('Unauthorized')
			expect(mocks.write).not.toHaveBeenCalled()
		},
	)

	it('refuses an item that is not in the supplied list', async () => {
		as(contributor)
		mocks.findFirst
			.mockResolvedValueOnce(item)
			.mockResolvedValueOnce({ ...othersList, createdById: 'u1' })

		await expect(
			updateListItemFields(item.id, fields, othersList.id),
		).rejects.toThrow('Resource not found in list')
		expect(mocks.write).not.toHaveBeenCalled()
	})

	it('saves inline edits to an owned section in an owned list', async () => {
		as(contributor)
		mocks.findFirst.mockResolvedValueOnce(item).mockResolvedValueOnce({
			...othersList,
			createdById: 'u1',
			resources: [member],
		})

		await updateListItemFields(item.id, fields, othersList.id)
		expect(mocks.write).toHaveBeenCalledWith({
			id: item.id,
			fields: { ...item.fields, ...fields },
		})
	})
})

describe('list membership writes', () => {
	it("refuses a contributor adding to someone else's list", async () => {
		as(contributor)
		await expect(
			addPostToList({
				postId: 'post_1',
				listId: 'list_1',
				metadata: { tier: 'premium' },
				tx,
				revalidate: false,
			}),
		).rejects.toThrow('Unauthorized')
		expect(mocks.insert).not.toHaveBeenCalled()
	})

	it('requires child update permission even on an owned list', async () => {
		as(contributor)
		mocks.txFindFirst.mockResolvedValueOnce(myList).mockResolvedValueOnce(lesson)
		await expect(
			addPostToList({
				postId: lesson.id,
				listId: myList.id,
				metadata: { tier: 'standard' },
				tx,
				revalidate: false,
			}),
		).rejects.toThrow('Unauthorized')
		expect(mocks.insert).not.toHaveBeenCalled()
	})

	it.each([
		{ tier: 'standard', extra: true },
		{ tier: 'unknown' },
	])('rejects invalid attach metadata: %j', async (metadata) => {
		as(createMongoAbility([{ action: 'manage', subject: 'all' }]))
		mocks.txFindFirst.mockResolvedValueOnce(myList).mockResolvedValueOnce(lesson)
		await expect(
			addPostToList({
				postId: lesson.id,
				listId: myList.id,
				metadata,
				tx,
				revalidate: false,
			}),
		).rejects.toBeInstanceOf(ZodError)
		expect(mocks.insert).not.toHaveBeenCalled()
	})

	it('uses the supplied transaction to authorize a newly created child', async () => {
		as(contributor)
		const ownedLesson = { ...lesson, createdById: 'u1' }
		const metadata = { tier: 'standard' }
		const edge = {
			resourceOfId: myList.id,
			resourceId: ownedLesson.id,
			position: 0,
			metadata,
		}
		const values = vi.fn()
		mocks.insert.mockReturnValueOnce({ values })
		mocks.txFindFirst.mockResolvedValueOnce(myList).mockResolvedValueOnce(ownedLesson)
		mocks.readEdge.mockResolvedValueOnce(edge)
		await expect(
			addPostToList({
				postId: ownedLesson.id,
				listId: myList.id,
				metadata,
				tx,
				revalidate: false,
			}),
		).resolves.toEqual(edge)
		expect(mocks.txFindFirst).toHaveBeenCalledTimes(2)
		expect(mocks.findFirst).not.toHaveBeenCalled()
		expect(values).toHaveBeenCalledWith(edge)
	})

	it("refuses a contributor removing from someone else's list", async () => {
		as(contributor)
		await expect(
			removePostFromList({ postId: 'post_1', listId: 'list_1' }),
		).rejects.toThrow('Unauthorized')
		expect(mocks.del).not.toHaveBeenCalled()
	})
})
