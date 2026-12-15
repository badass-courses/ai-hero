import { createMongoAbility } from '@casl/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getServerAuthSession: vi.fn(),
	getVideoResource: vi.fn(),
	findResources: vi.fn(),
	delete: vi.fn(),
	where: vi.fn(),
	send: vi.fn(),
	invalidateLessonTranscript: vi.fn(),
}))

vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: { getVideoResource: mocks.getVideoResource },
	db: {
		query: { contentResource: { findMany: mocks.findResources } },
		delete: mocks.delete,
	},
}))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: mocks.send } }))
vi.mock('@/lib/lesson-transcript-cache', () => ({
	lessonTranscriptTag: (id: string) => `test-transcript:${id}`,
	invalidateLessonTranscript: mocks.invalidateLessonTranscript,
}))
vi.mock('@/server/logger', () => ({ log: { info: vi.fn(), error: vi.fn() } }))

import { VIDEO_DETACHED_EVENT } from '@/inngest/events/video-attachment'

import {
	detachVideoResourceFromPost,
	getVideoResource,
} from './video-resource-query'

const video = { id: 'video-1' }
const editorSession = { user: { id: 'editor-1' } }
const post = { id: 'post-test', type: 'post', createdById: 'different-editor' }
const admin = createMongoAbility([{ action: 'manage', subject: 'all' }])
const contributor = createMongoAbility([
	{
		action: 'update',
		subject: 'Content',
		conditions: { createdById: editorSession.user.id },
	},
])

describe('getVideoResource editor action', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.getVideoResource.mockResolvedValue(video)
	})

	it('requires a session before reading the video', async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: null,
			ability: createMongoAbility([{ action: 'create', subject: 'Content' }]),
		})

		await expect(getVideoResource(video.id)).rejects.toThrow('Unauthorized')
		expect(mocks.getVideoResource).not.toHaveBeenCalled()
	})

	it('refuses a session that can only read Content', async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'learner-1' } },
			ability: createMongoAbility([{ action: 'read', subject: 'Content' }]),
		})

		await expect(getVideoResource(video.id)).rejects.toThrow('Unauthorized')
		expect(mocks.getVideoResource).not.toHaveBeenCalled()
	})

	it.each(['create', 'update'])(
		'returns the record with %s Content ability',
		async (action) => {
			mocks.getServerAuthSession.mockResolvedValue({
				session: editorSession,
				ability: createMongoAbility([{ action, subject: 'Content' }]),
			})

			await expect(getVideoResource(video.id)).resolves.toBe(video)
			expect(mocks.getVideoResource).toHaveBeenCalledTimes(1)
			expect(mocks.getVideoResource).toHaveBeenCalledWith(video.id)
		},
	)
})

describe('detachVideoResourceFromPost', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.findResources.mockResolvedValue([post])
		mocks.delete.mockReturnValue({ where: mocks.where })
	})

	it.each([
		{ label: 'anonymous caller', session: null, ability: admin },
		{
			label: 'contributor who does not own the post',
			session: editorSession,
			ability: contributor,
		},
	])('refuses a $label before deleting or emitting an event', async (auth) => {
		mocks.getServerAuthSession.mockResolvedValue(auth)
		await expect(
			detachVideoResourceFromPost(post.id, video.id),
		).rejects.toThrow('Unauthorized')
		expect(mocks.delete).not.toHaveBeenCalled()
		expect(mocks.send).not.toHaveBeenCalled()
		expect(mocks.invalidateLessonTranscript).not.toHaveBeenCalled()
	})

	it.each([
		{ label: 'admin', ability: admin, createdById: post.createdById },
		{
			label: 'owner',
			ability: contributor,
			createdById: editorSession.user.id,
		},
	])('lets an $label detach the video', async ({ ability, createdById }) => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: editorSession,
			ability,
		})
		mocks.findResources.mockResolvedValue([{ ...post, createdById }])
		await expect(detachVideoResourceFromPost(post.id, video.id)).resolves.toBe(
			true,
		)
		expect(mocks.where).toHaveBeenCalledOnce()
		expect(mocks.invalidateLessonTranscript).toHaveBeenCalledWith(
			`test-transcript:${post.id}`,
		)
		expect(mocks.send).toHaveBeenCalledWith({
			name: VIDEO_DETACHED_EVENT,
			data: { postId: post.id, videoResourceId: video.id },
		})
	})
})
