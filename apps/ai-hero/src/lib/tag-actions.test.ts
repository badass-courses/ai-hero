import { createMongoAbility } from '@casl/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getServerAuthSession: vi.fn(),
	findResources: vi.fn(),
	findPostTag: vi.fn(),
	insert: vi.fn(),
	update: vi.fn(),
	delete: vi.fn(),
	values: vi.fn(),
	where: vi.fn(),
	revalidateTag: vi.fn(),
}))

vi.mock('@/db', () => ({
	courseBuilderAdapter: {},
	db: {
		query: {
			contentResource: { findMany: mocks.findResources },
			contentResourceTag: { findFirst: mocks.findPostTag },
		},
		insert: mocks.insert,
		update: mocks.update,
		delete: mocks.delete,
	},
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('@/server/logger', () => ({ log: {} }))
vi.mock('@/inngest/inngest.server', () => ({ inngest: {} }))
vi.mock('@/lib/github-source-sync', () => ({
	syncPostFromGithubSource: vi.fn(),
}))
vi.mock('./typesense-query', () => ({}))
vi.mock('next/cache', () => ({
	revalidatePath: vi.fn(),
	revalidateTag: mocks.revalidateTag,
	unstable_cache: (fn: unknown) => fn,
}))
vi.mock('react', async (orig) => ({
	...(await orig<typeof import('react')>()),
	cache: (fn: unknown) => fn,
}))

import { addTagToPost, removeTagFromPost } from './posts-query'
import { createTag, updateTag } from './tags-query'

const post = { id: 'post-test', type: 'post', createdById: 'owner-test' }
const tag = {
	id: 'tag-test',
	type: 'topic' as const,
	fields: { name: 'Test', label: 'Test', slug: 'test' },
	createdAt: new Date(0),
	updatedAt: new Date(0),
}
const session = { user: { id: 'caller-test' } }
const admin = createMongoAbility([{ action: 'manage', subject: 'all' }])
const learner = createMongoAbility([{ action: 'read', subject: 'Content' }])
const contributor = createMongoAbility([
	{
		action: 'manage',
		subject: 'Content',
		conditions: { createdById: session.user.id },
	},
])

beforeEach(() => {
	vi.resetAllMocks()
	mocks.findResources.mockResolvedValue([post])
	mocks.insert.mockReturnValue({ values: mocks.values })
	mocks.update.mockReturnValue({ set: () => ({ where: mocks.where }) })
	mocks.delete.mockReturnValue({ where: mocks.where })
})

describe.each([
	{
		name: 'createTag',
		run: () => createTag(tag),
		write: mocks.insert,
		result: tag,
	},
	{
		name: 'updateTag',
		run: () => updateTag(tag),
		write: mocks.update,
		result: tag,
	},
	{
		name: 'addTagToPost',
		run: () => addTagToPost(post.id, tag.id),
		write: mocks.insert,
		result: undefined,
	},
	{
		name: 'removeTagFromPost',
		run: () => removeTagFromPost(post.id, tag.id),
		write: mocks.delete,
		result: undefined,
	},
])('$name', ({ run, write, result }) => {
	it.each([
		{ label: 'anonymous caller', session: null, ability: admin },
		{ label: 'learner', session, ability: learner },
		{
			label: 'contributor without access to the target',
			session,
			ability: contributor,
		},
	])('refuses a $label before any write', async (auth) => {
		mocks.getServerAuthSession.mockResolvedValue(auth)
		await expect(run()).rejects.toThrow('Unauthorized')
		expect(write).not.toHaveBeenCalled()
		expect(mocks.revalidateTag).not.toHaveBeenCalled()
	})

	it('lets an admin write', async () => {
		mocks.getServerAuthSession.mockResolvedValue({ session, ability: admin })
		await expect(run()).resolves.toEqual(result)
		expect(write).toHaveBeenCalledOnce()
	})
})

it.each([addTagToPost, removeTagFromPost])(
	'lets an owner call %s',
	async (action) => {
		mocks.getServerAuthSession.mockResolvedValue({
			session,
			ability: contributor,
		})
		mocks.findResources.mockResolvedValue([
			{ ...post, createdById: session.user.id },
		])
		await expect(action(post.id, tag.id)).resolves.toBeUndefined()
		expect(
			action === addTagToPost ? mocks.insert : mocks.delete,
		).toHaveBeenCalledOnce()
	},
)
