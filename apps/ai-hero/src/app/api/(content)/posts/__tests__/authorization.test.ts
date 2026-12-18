import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getAbility } from '@/ability'

const mocks = vi.hoisted(() => ({
	auth: vi.fn(),
	findPost: vi.fn(),
	getAllPosts: vi.fn(),
	getAllPostsForUser: vi.fn(),
	writeNewPost: vi.fn(),
	writePostUpdate: vi.fn(),
}))

vi.mock('@/db', () => ({
	db: { query: { contentResource: { findFirst: mocks.findPost } } },
	courseBuilderAdapter: {},
}))
vi.mock('@/lib/posts-query', () => ({
	getAllPosts: mocks.getAllPosts,
	writeNewPostToDatabase: mocks.writeNewPost,
	deletePostFromDatabase: vi.fn(),
}))
vi.mock('@/lib/post-author-read-query', () => ({
	getAllPostsForUser: mocks.getAllPostsForUser,
}))
vi.mock('@/lib/post-update.server', () => ({
	writePostUpdateToDatabase: mocks.writePostUpdate,
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: vi.fn() } }))
vi.mock('@/server/ability-for-request', () => ({
	getUserAbilityForRequest: mocks.auth,
}))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/server/logger', () => ({
	log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { GET, POST, PUT } from '../route'

const draft = {
	id: 'post_own',
	type: 'post',
	createdById: 'author',
	createdAt: null,
	updatedAt: null,
	deletedAt: null,
	organizationId: null,
	createdByOrganizationMembershipId: null,
	fields: {
		title: 'Draft',
		slug: 'draft',
		state: 'draft',
		visibility: 'private',
	},
}
const other = {
	...draft,
	id: 'post_other',
	createdById: 'other',
	fields: { ...draft.fields, state: 'published', visibility: 'public' },
}

function signIn(role: string) {
	const user = { id: 'author', roles: [{ name: role }] }
	mocks.auth.mockResolvedValue({
		user,
		authMethod: 'session',
		ability: getAbility({ user }),
	})
}

function request(method: string, query = '', body?: object) {
	return new NextRequest(`http://localhost/api/posts${query}`, {
		method,
		...(body && { body: JSON.stringify(body) }),
	})
}

beforeEach(() => {
	vi.resetAllMocks()
	signIn('contributor')
	mocks.getAllPosts.mockResolvedValue([draft, other])
	mocks.getAllPostsForUser.mockResolvedValue([draft])
	mocks.writeNewPost.mockResolvedValue(draft)
	mocks.writePostUpdate.mockResolvedValue(draft)
})

describe('posts authorization', () => {
	it.each(['contributor', 'reviewer'])(
		'lists only the %s’s posts',
		async (role) => {
			signIn(role)
			const response = await GET(request('GET'))
			expect(response.status).toBe(200)
			expect(await response.json()).toEqual([draft])
			expect(mocks.getAllPostsForUser).toHaveBeenCalledWith('author')
			expect(mocks.getAllPosts).not.toHaveBeenCalled()
		},
	)

	it('keeps admin inventory workspace-wide', async () => {
		signIn('admin')
		const response = await GET(request('GET'))
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual([draft, other])
	})

	it('lets the contributor create their own post', async () => {
		const response = await POST(
			request('POST', '', { title: 'Draft', postType: 'article' }),
		)
		expect(response.ok).toBe(true)
		expect(mocks.writeNewPost).toHaveBeenCalledWith(
			expect.objectContaining({ createdById: 'author' }),
		)
	})

	it.each(['save', 'publish'])(
		'lets the contributor %s their draft',
		async (action) => {
			mocks.findPost.mockResolvedValue(draft)
			const response = await PUT(
				request('PUT', `?id=${draft.id}&action=${action}`, {
					id: draft.id,
					fields: { title: 'Edited', slug: draft.fields.slug },
				}),
			)
			expect(response.status).toBe(200)
			expect(mocks.writePostUpdate).toHaveBeenCalledWith(
				expect.objectContaining({ action, updatedById: 'author' }),
			)
		},
	)

	it('checks video type on a legacy changelog body edit', async () => {
		const fields = { ...draft.fields, slug: 'skills-changelog-test' }
		mocks.findPost
			.mockResolvedValueOnce({ ...draft, fields })
			.mockResolvedValueOnce({ ...draft, type: 'lesson' })
		const response = await PUT(request('PUT', `?id=${draft.id}&action=save`, {
			id: draft.id,
			fields: { ...fields, body: '<Video resourceId="fixture" />' },
		}))
		expect(response.status).toBe(403)
		expect(mocks.writePostUpdate).not.toHaveBeenCalled()
	})

	it('refuses a foreign video in an ordinary post before writing', async () => {
		mocks.findPost
			.mockResolvedValueOnce(draft)
			.mockResolvedValueOnce({ ...draft, type: 'videoResource', createdById: 'other' })
		const response = await PUT(request('PUT', `?id=${draft.id}&action=save`, {
			id: draft.id,
			fields: { ...draft.fields, body: '<Video resourceId="fixture-video" />' },
		}))
		expect(response.status).toBe(403)
		expect(mocks.writePostUpdate).not.toHaveBeenCalled()
	})

	it.each([other, undefined])(
		'returns forbidden without writing for an unowned or unavailable post (%#)',
		async (post) => {
			mocks.findPost.mockResolvedValue(post)
			const response = await PUT(
				request('PUT', `?id=${other.id}&action=publish`, {}),
			)
			expect(response.status).toBe(403)
			expect(mocks.writePostUpdate).not.toHaveBeenCalled()
		},
	)
})
