import { NextRequest } from 'next/server'
import { getAbility } from '@/ability'
import { PUT as updateLessonRoute } from '@/app/api/(content)/lessons/route'
import { POST as createChangelog } from '@/app/api/(content)/skills/changelog/route'
import { contentResource, contentResourceResource } from '@/db/schema'
import { buildPersonalAccessTokenAbility } from '@/server/pat-scopes'
import { createTRPCContext } from '@/trpc/api/trpc'
import { videoResourceRouter } from '@/trpc/api/routers/videoResource'
import type { SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'

import { createLesson } from './lessons/lessons.service'
import { createPost } from './posts-query'
import { autoUpdateSkillChangelog, updateSkillChangelog } from './skill-changelog-mutations'
import { attachVideoResourceToPost } from './video-resource-query'

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	requestAuth: vi.fn(),
	writeLesson: vi.fn(),
	writeLessonUpdate: vi.fn(),
	getSkillChangelogForEdit: vi.fn(),
	updateContentResourceFields: vi.fn(),
	findFirst: vi.fn(),
	findMany: vi.fn(),
	findExistingVideos: vi.fn(),
	insert: vi.fn(),
	delete: vi.fn(),
	send: vi.fn(),
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/server/ability-for-request', () => ({
	getUserAbilityForRequest: mocks.requestAuth,
}))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('@/server/logger', () => ({
	log: { debug: vi.fn(), info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock('@/lib/lesson-read-query', () => ({}))
vi.mock('@/lib/lesson-update.server', () => ({ writeLessonUpdateToDatabase: mocks.writeLessonUpdate }))
vi.mock('@/lib/workshops-query', () => ({ getWorkshopsForLesson: async () => [] }))
vi.mock('@/lib/lesson-write.server', () => ({
	writeNewLessonToDatabase: mocks.writeLesson,
}))
vi.mock('@/lib/skill-changelog-query', () => ({
	getSkillChangelogForEdit: mocks.getSkillChangelogForEdit,
	SKILL_CHANGELOG_RESOURCE_TYPE: 'skill-changelog',
	SKILL_CHANGELOG_SLUG_PREFIX: 'skill-changelog-',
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
	courseBuilderAdapter: { updateContentResourceFields: mocks.updateContentResourceFields },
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
	return user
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

describe('createLesson video attachment', () => {
	const data = {
		title: 'New lesson',
		lessonType: 'lesson',
		videoResourceId: otherVideo.id,
	}

	it('refuses a contributor before invoking the writer', async () => {
		const user = signIn('contributor')
		await expect(
			createLesson({ data, userId: user.id, ability: getAbility({ user }) }),
		).rejects.toMatchObject({ statusCode: 403 })
		expect(mocks.writeLesson).not.toHaveBeenCalled()
	})

	it('passes the video ID to the writer for an admin', async () => {
		const user = signIn('admin')
		mocks.writeLesson.mockResolvedValue(existingPost)
		await createLesson({ data, userId: user.id, ability: getAbility({ user }) })
		expect(mocks.writeLesson).toHaveBeenCalledWith({
			...data,
			createdById: user.id,
		})
	})
})

describe('lesson body embed authorization', () => {
	const lesson = {
		...nonVideo,
		createdAt: null,
		updatedAt: null,
		organizationId: null,
		createdByOrganizationMembershipId: null,
		fields: { slug: 'lesson', title: 'A lesson', body: '<Video resourceId="existing" />' },
	}

	function save(body: string, role: 'admin' | 'contributor') {
		const user = signIn(role)
		mocks.requestAuth.mockResolvedValue({ user, ability: getAbility({ user }), authMethod: 'session' })
		mocks.findFirst.mockResolvedValueOnce(lesson)
		mocks.writeLessonUpdate.mockResolvedValue(lesson)
		return Promise.resolve(updateLessonRoute(new NextRequest('http://localhost/api/lessons?id=lesson', {
			method: 'PUT',
			body: JSON.stringify({ id: lesson.id, action: 'save', fields: { ...lesson.fields, body } }),
		}))).then(async (response) => ({ status: response.status, json: await response.json() }))
	}

	it('refuses a foreign video before writing', async () => {
		expect(await save('<Video resourceId="other-video" />', 'contributor')).toMatchObject({ status: 403 })
		expect(mocks.writeLessonUpdate).not.toHaveBeenCalled()
	})

	it.each(['<Video resourceId={undefined} />', '<ProjectVideo'])(
		'allows an admin to write %s without resolving it',
		async (body) => {
			expect(await save(body, 'admin')).toMatchObject({ status: 200 })
			expect(mocks.writeLessonUpdate).toHaveBeenCalled()
			expect(mocks.findFirst).toHaveBeenCalledTimes(1)
		},
	)

	it('skips authorization for an unchanged body included in a save', async () => {
		const result = await save(lesson.fields.body, 'contributor')
		expect(result.status, JSON.stringify(result.json)).toBe(200)
		expect(mocks.writeLessonUpdate).toHaveBeenCalled()
		expect(mocks.findFirst).toHaveBeenCalledTimes(1)
	})
})

describe('POST /api/skills/changelog video attachment', () => {
	function request(fields = { videoResourceId: otherVideo.id } as { videoResourceId?: string; body?: string }, auth: 'session' | 'pat' = 'pat') {
		return new NextRequest('http://localhost/api/skills/changelog', {
			method: 'POST',
			headers: auth === 'session'
				? { Origin: 'http://localhost', 'Content-Type': 'application/json' }
				: { Authorization: 'Bearer fixture-token' },
			body: JSON.stringify({ title: 'New changelog', ...fields }),
		})
	}

	function signInWithToken(role: 'admin' | 'contributor', scopes: string[]) {
		mocks.requestAuth.mockResolvedValue({
			user: signIn(role),
			authMethod: 'personal-access-token',
			ability: buildPersonalAccessTokenAbility(scopes),
		})
	}

	it('refuses another user’s video even with the relation scope', async () => {
		signInWithToken('contributor', ['content:write', 'content:relations'])
		const response = await createChangelog(request())
		expect(response.status).toBe(403)
		expectNoWrites()
	})

	it('allows an admin token with the relation scope to attach the video', async () => {
		signInWithToken('admin', ['content:write', 'content:relations'])
		const response = await createChangelog(request())
		expect(response.status).toBe(201)
		const body = await response.json()
		expect(insertEdge).toHaveBeenCalledWith({
			resourceOfId: body.id,
			resourceId: otherVideo.id,
		})
	})

	it('still requires the relation scope for admins using a scoped token', async () => {
		signInWithToken('admin', ['content:write'])
		const response = await createChangelog(request())
		expect(response.status).toBe(403)
		expect(mocks.findFirst).not.toHaveBeenCalled()
		expectNoWrites()
	})

	describe.each(['session', 'pat'] as const)('%s embeds', (auth) => {
		beforeEach(() => signInWithToken('contributor', ['content:write', 'content:relations']))

		it.each([otherVideo, nonVideo, deletedVideo])('refuses $id before writing', async (video) => {
			const body = `<Video resourceId="${ownVideo.id}" />\n\n<Video resourceId="${video.id}" />`
			expect((await createChangelog(request({ body }, auth))).status).toBe(403)
			expectNoWrites()
		})

		it('accepts an editable video', async () => {
			const body = `<ProjectVideo resourceId="${ownVideo.id}" />`
			expect((await createChangelog(request({ body }, auth))).status).toBe(201)
			expect(inserted[0]?.fields).toMatchObject({ body })
			expect(insertEdge).not.toHaveBeenCalled()
		})

		it('lets an admin embed another author’s video', async () => {
			signInWithToken('admin', ['content:write', 'content:relations'])
			const body = `<Video resourceId="${otherVideo.id}" />`
			expect((await createChangelog(request({ body }, auth))).status).toBe(201)
		})

		it('preserves ordinary Markdown without embed lookups', async () => {
			const body = 'Example: `<Video resourceId="example" />`'
			expect((await createChangelog(request({ body }, auth))).status).toBe(201)
			expect(inserted[0]?.fields).toMatchObject({ body })
			expect(mocks.findFirst).toHaveBeenCalledTimes(1) // read back the changelog
		})
	})

	it('does not fall back from a failed bearer request to a browser session', async () => {
		signIn('admin')
		mocks.requestAuth.mockResolvedValue({ user: null })
		expect((await createChangelog(request({ body: 'Notes' }))).status).toBe(401)
		expect(mocks.session).not.toHaveBeenCalled()
		expectNoWrites()
	})
})

describe('changelog editor video embeds', () => {
	const id = 'changelog'
	const fields = { title: 'An update', slug: 'an-update', state: 'draft' as const }

	beforeEach(() => {
		mocks.getSkillChangelogForEdit.mockResolvedValue({
			id, type: 'skill-changelog', createdById: contributorId, fields,
		})
	})

	it.each([updateSkillChangelog, autoUpdateSkillChangelog])('refuses an unauthorized embed before saving', async (update) => {
		const body = `<ProjectVideo resourceId="${otherVideo.id}" />`
		await expect(update({ id, fields: { ...fields, body } })).rejects.toThrow('Unauthorized')
		expect(mocks.updateContentResourceFields).not.toHaveBeenCalled()
	})

	it('persists an editable embed unchanged', async () => {
		const body = `<Video resourceId="${ownVideo.id}" />`
		await updateSkillChangelog({ id, fields: { ...fields, body } })
		expect(mocks.updateContentResourceFields).toHaveBeenCalledWith({ id, fields: { ...fields, body } })
	})
})
