import { getAbility } from '@/ability'
import { contentResource, contentResourceResource } from '@/db/schema'
import { createTRPCContext } from '@/trpc/api/trpc'
import { videoResourceRouter } from '@/trpc/api/routers/videoResource'
import type { SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'

import { createPost } from './posts-query'
import { attachVideoResourceToPost } from './video-resource-query'

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	findFirst: vi.fn(),
	findMany: vi.fn(),
	findExistingVideos: vi.fn(),
	insert: vi.fn(),
	delete: vi.fn(),
	send: vi.fn(),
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
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: mocks.send } }))
vi.mock('@/lib/github-source-sync', () => ({}))
vi.mock('@/lib/typesense-query', () => ({ upsertPostToTypeSense: vi.fn() }))
vi.mock('@coursebuilder/video-processing/mux', () => ({}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {},
	db: {
		query: {
			contentResource: { findFirst: mocks.findFirst, findMany: mocks.findMany },
			contentResourceResource: { findMany: mocks.findExistingVideos },
		},
		insert: mocks.insert,
		delete: mocks.delete,
	},
}))

const postId = 'existing-post'
const contributorId = 'contributor'
const adminId = 'admin'
const newPost = { title: 'New post', postType: 'article', createdById: 'other' }
const existingPost = { id: postId, type: 'post', createdById: contributorId }
const ownVideo = {
	id: 'owned-video',
	type: 'videoResource',
	createdById: contributorId,
	deletedAt: null,
	fields: { state: 'processing' },
}
const otherVideo = { ...ownVideo, id: 'other-video', createdById: 'other' }
const nonVideo = { ...ownVideo, id: 'lesson', type: 'lesson' }
const otherPost = { ...existingPost, id: 'other-post', createdById: 'other' }
const deletedVideo = { ...ownVideo, id: 'deleted-video', deletedAt: new Date() }
const dialect = new MySqlDialect()
const rows = [
	existingPost,
	otherPost,
	ownVideo,
	otherVideo,
	nonVideo,
	deletedVideo,
]
const inserted: Array<typeof contentResource.$inferInsert> = []
const insertEdge = vi.fn()

function signIn(role: 'contributor' | 'admin') {
	const user = {
		id: role === 'admin' ? adminId : contributorId,
		roles: [{ name: role }],
	}
	mocks.session.mockResolvedValue({
		session: { user },
		ability: getAbility({ user }),
	})
}

beforeEach(() => {
	vi.resetAllMocks()
	inserted.length = 0
	signIn('contributor')
	mocks.findFirst.mockImplementation(async ({ where }: { where: SQL }) => {
		const { params } = dialect.sqlToQuery(where)
		return [...rows, ...inserted].find(({ id }) => params.includes(id))
	})
	mocks.findMany.mockImplementation(async ({ where }: { where: SQL }) => {
		const { params } = dialect.sqlToQuery(where)
		return rows.filter(({ id }) => params.includes(id))
	})
	mocks.findExistingVideos.mockResolvedValue([{ resourceId: 'old-video' }])
	mocks.delete.mockReturnValue({ where: vi.fn() })
	mocks.insert.mockImplementation((table: unknown) => ({
		values:
			table === contentResource
				? (row: typeof contentResource.$inferInsert) =>
						inserted.push({
							createdAt: new Date(),
							updatedAt: null,
							deletedAt: null,
							organizationId: null,
							createdByOrganizationMembershipId: null,
							...row,
						})
				: insertEdge,
	}))
})

async function attachViaTrpc(parentId: string, videoResourceId: string) {
	const context = await createTRPCContext({ headers: new Headers() })
	return videoResourceRouter.createCaller(context).attachToPost({
		postId: parentId,
		videoResourceId,
	})
}

function expectNoWrites() {
	expect(mocks.insert).not.toHaveBeenCalled()
	expect(mocks.delete).not.toHaveBeenCalled()
	expect(mocks.send).not.toHaveBeenCalled()
}

describe('createPost video attachment', () => {
	it.each([otherVideo.id, nonVideo.id, deletedVideo.id, 'missing-video'])(
		'refuses %s before creating the post',
		async (videoResourceId) => {
			await expect(createPost({ ...newPost, videoResourceId })).rejects.toThrow(
				'Unauthorized',
			)
			expectNoWrites()
		},
	)

	it('rejects malformed input before writing', async () => {
		await expect(createPost({ ...newPost, title: '' })).rejects.toBeInstanceOf(
			ZodError,
		)
		expectNoWrites()
	})

	it('uses the contributor as author and can attach their own video', async () => {
		const post = await createPost({ ...newPost, videoResourceId: ownVideo.id })
		expect(post.createdById).toBe(contributorId)
		expect(insertEdge).toHaveBeenCalledWith({
			resourceOfId: post.id,
			resourceId: ownVideo.id,
		})
	})

	it.each([
		{ createdById: newPost.createdById, expected: newPost.createdById },
		{ createdById: '', expected: adminId },
	])(
		'lets an admin attach another user’s video and set the author to $expected',
		async ({ createdById, expected }) => {
			signIn('admin')
			const post = await createPost({
				...newPost,
				createdById,
				videoResourceId: otherVideo.id,
			})
			expect(post.createdById).toBe(expected)
			expect(insertEdge).toHaveBeenCalledWith({
				resourceOfId: post.id,
				resourceId: otherVideo.id,
			})
		},
	)
})

describe.each([
	{ entry: 'server action', attach: attachVideoResourceToPost },
	{ entry: 'tRPC', attach: attachViaTrpc },
])('$entry video attachment', ({ attach }) => {
	it('checks the video on an owned post and refuses another user’s video', async () => {
		await expect(attach(postId, otherVideo.id)).rejects.toThrow('Unauthorized')
		expect(mocks.findFirst).toHaveBeenCalled()
		expectNoWrites()
	})

	it('still checks update access on the parent even for an owned video', async () => {
		await expect(attach(otherPost.id, ownVideo.id)).rejects.toThrow(
			'Unauthorized',
		)
		expectNoWrites()
	})

	it.each([nonVideo.id, deletedVideo.id, 'missing-video'])(
		'refuses %s even for an admin, without detaching the old video',
		async (id) => {
			signIn('admin')
			await expect(attach(postId, id)).rejects.toThrow('Unauthorized')
			expectNoWrites()
		},
	)

	it.each([
		{ role: 'contributor', video: ownVideo },
		{ role: 'admin', video: otherVideo },
	] as const)(
		'lets a $role attach an editable video',
		async ({ role, video }) => {
			signIn(role)
			await expect(attach(postId, video.id)).resolves.toBe(true)
			expect(mocks.delete).toHaveBeenCalledWith(contentResourceResource)
			expect(mocks.insert).toHaveBeenCalledWith(contentResourceResource)
			expect(insertEdge).toHaveBeenCalledWith({
				resourceOfId: postId,
				resourceId: video.id,
			})
		},
	)
})
