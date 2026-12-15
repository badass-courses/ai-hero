import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(),
	write: vi.fn(),
	index: vi.fn(),
	getServerAuthSession: vi.fn(),
	log: { error: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: { updateContentResourceFields: mocks.write },
	db: { query: { contentResource: { findFirst: mocks.findFirst } } },
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@/inngest/inngest.server', () => ({ inngest: {} }))
vi.mock('@/lib/github-source-sync', () => ({
	syncPostFromGithubSource: vi.fn(),
}))
vi.mock('next/cache', () => ({
	revalidatePath: vi.fn(),
	revalidateTag: vi.fn(),
	unstable_cache: (fn: unknown) => fn,
}))
vi.mock('@upstash/redis', () => ({
	Redis: { fromEnv: () => ({ get: vi.fn(), set: vi.fn() }) },
}))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
vi.mock('react', async (orig) => ({
	...(await orig<typeof import('react')>()),
	cache: (fn: unknown) => fn,
}))

vi.mock('./typesense-query', () => ({
	deletePostInTypeSense: vi.fn(),
	upsertPostToTypeSense: mocks.index,
}))

import { createMongoAbility } from '@casl/ability'
import { getPost, updatePost } from './posts-query'
import { PostUpdateSchema } from './posts'

describe('updatePost action boundary', () => {
	it('rejects an action outside the post action schema before checking permissions', async () => {
		vi.clearAllMocks()
		// Server action inputs arrive as runtime values, not typed arguments.
		await expect(
			Reflect.apply(updatePost, undefined, [{ id: 'post-1', fields: {} }, 'manage']),
		).rejects.toThrow('Invalid post action')
		expect(mocks.getServerAuthSession).not.toHaveBeenCalled()
		expect(mocks.findFirst).not.toHaveBeenCalled()
	})
})

describe('updatePost record permissions', () => {
	const id = 'post-fixture'
	const fields = {
		title: 'Fixture title',
		slug: 'fixture',
		state: 'published' as const,
		visibility: 'public' as const,
	}
	const input = PostUpdateSchema.parse({ id, fields, resources: [] })
	const ownOnly = {
		action: 'manage',
		subject: 'Content',
		conditions: { createdById: 'editor' },
	}
	const read = { action: 'read', subject: 'Content' }

	beforeEach(() => {
		vi.clearAllMocks()
		mocks.findFirst.mockResolvedValue({
			id,
			type: 'post',
			createdById: 'editor',
			createdAt: null,
			updatedAt: null,
			deletedAt: null,
			organizationId: null,
			createdByOrganizationMembershipId: null,
			fields,
			resources: [],
		})
	})

	it.each([
		['reviewer', [read]],
		['non-owner contributor', [read, { ...ownOnly, conditions: { createdById: 'other' } }]],
		['save-only grant', [read, { action: 'save', subject: 'Content' }]],
	] as const)('refuses a %s without writing or indexing', async (_role, rules) => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'other' } },
			ability: createMongoAbility([...rules]),
		})
		await expect(updatePost(input, 'save', false)).rejects.toThrow('Unauthorized')
		expect(mocks.write).not.toHaveBeenCalled()
		expect(mocks.index).not.toHaveBeenCalled()
	})

	it.each([
		['owning contributor', 'editor', ownOnly],
		['admin', 'other', { action: 'manage', subject: 'all' }],
	] as const)('allows an %s to save', async (_role, userId, rule) => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: userId } },
			ability: createMongoAbility([rule]),
		})
		await updatePost(input, 'save', false)
		expect(mocks.write).toHaveBeenCalledOnce()
	})
})

describe('getPost', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.getServerAuthSession.mockResolvedValue({
			ability: { can: () => false },
		})
	})

	it('is null with a debug log and no error log when no row matches', async () => {
		mocks.findFirst.mockResolvedValue(undefined)

		await expect(getPost('missing-post')).resolves.toBeNull()
		expect(mocks.log.debug).toHaveBeenCalledWith('post.not_found', {
			slugOrId: 'missing-post',
		})
		expect(mocks.log.error).not.toHaveBeenCalled()
	})

	it('still logs post.parse.error for a malformed row', async () => {
		mocks.findFirst.mockResolvedValue({ id: 'post-1', type: 'post' })

		await expect(getPost('post-1')).resolves.toBeNull()
		expect(mocks.log.error).toHaveBeenCalledWith(
			'post.parse.error',
			expect.objectContaining({ scope: 'single' }),
		)
	})
})
