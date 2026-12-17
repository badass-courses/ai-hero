import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getAllLessons: vi.fn(),
	getAllPosts: vi.fn(),
	getAllPostsForUser: vi.fn(),
	log: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

vi.mock('next/cache', () => ({
	revalidatePath: vi.fn(),
	revalidateTag: vi.fn(),
}))
vi.mock('@/db', () => ({ courseBuilderAdapter: {}, db: {} }))
vi.mock('@/inngest/events/resource-management', () => ({
	RESOURCE_CREATED_EVENT: 'resource/created',
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: { send: vi.fn() },
}))
vi.mock('@/lib/lesson-read-query', () => ({
	getAllLessons: mocks.getAllLessons,
}))
vi.mock('@/lib/lesson-write.server', () => ({
	deleteLessonFromDatabase: vi.fn(),
	writeNewLessonToDatabase: vi.fn(),
}))
vi.mock('@/lib/post-author-read-query', () => ({
	getAllPostsForUser: mocks.getAllPostsForUser,
}))
vi.mock('@/lib/posts-query', () => ({
	deletePostFromDatabase: vi.fn(),
	getAllPosts: mocks.getAllPosts,
	writeNewPostToDatabase: vi.fn(),
}))
vi.mock('@/lib/lesson-update.server', () => ({
	writeLessonUpdateToDatabase: vi.fn(),
}))
vi.mock('@/lib/post-update.server', () => ({
	writePostUpdateToDatabase: vi.fn(),
}))
vi.mock('@/lib/typesense-query', () => ({
	deletePostInTypeSense: vi.fn(),
	upsertPostToTypeSense: vi.fn(),
}))
vi.mock('@/lib/workshops-query', () => ({ getWorkshopsForLesson: vi.fn() }))
vi.mock('@/server/logger', () => ({ log: mocks.log }))

import { createAppAbility } from '@/ability'
import { getLessons } from '@/lib/lessons/lessons.service'
import { getPosts } from '@/lib/posts/posts.service'
import { buildPersonalAccessTokenAbility } from '@/server/pat-scopes'

describe('privileged content service lists', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.getAllLessons.mockResolvedValue([{ id: 'lesson_draft' }])
		mocks.getAllPosts.mockResolvedValue([{ id: 'post_draft' }])
		mocks.getAllPostsForUser.mockResolvedValue([{ id: 'post_owned' }])
	})

	it('returns every post instead of owner-filtering a PAT by attribution user', async () => {
		const ability = buildPersonalAccessTokenAbility(['content:read'])

		await expect(
			getPosts({ userId: 'attribution-user', ability }),
		).resolves.toEqual([{ id: 'post_draft' }])
		expect(mocks.getAllPosts).toHaveBeenCalledOnce()
		expect(mocks.getAllPostsForUser).not.toHaveBeenCalled()
	})

	it('allows a content PAT through the all-lessons read gate', async () => {
		const ability = buildPersonalAccessTokenAbility(['content:read'])

		await expect(
			getLessons({ userId: 'attribution-user', ability }),
		).resolves.toEqual([{ id: 'lesson_draft' }])
		expect(mocks.getAllLessons).toHaveBeenCalledOnce()
	})

	it('returns an editable draft, not drafts visible only via a contextual read rule', async () => {
		const owned = { id: 'editable', fields: { state: 'draft' }, createdById: 'editor' }
		const other = { id: 'other', fields: { state: 'draft' }, createdById: 'other' }
		mocks.getAllLessons.mockResolvedValue([owned, other])
		const ability = createAppAbility([
			{ action: 'read', subject: 'Content', conditions: { id: other.id } },
			{ action: 'update', subject: 'Content', conditions: { createdById: 'editor' } },
		])

		await expect(getLessons({ ability })).resolves.toEqual([owned])
	})

	it('keeps globally readable drafts and respects explicit read denials', async () => {
		const allowed = { id: 'allowed', fields: { state: 'draft' } }
		const denied = { id: 'denied', fields: { state: 'draft' } }
		mocks.getAllLessons.mockResolvedValue([allowed, denied])
		const ability = createAppAbility([
			{ action: 'read', subject: 'Content' },
			{ action: 'read', subject: 'Content', conditions: { id: allowed.id } },
			{ action: 'read', subject: 'Content', inverted: true, conditions: { id: denied.id } },
		])

		await expect(getLessons({ ability })).resolves.toEqual([allowed])
	})
})
