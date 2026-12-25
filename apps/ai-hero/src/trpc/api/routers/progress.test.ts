import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	auth: vi.fn(),
	cookies: vi.fn(async () => ({ get: () => undefined })),
	findOrCreateUser: vi.fn(),
	getModuleProgress: vi.fn(),
	getLessonProgress: vi.fn(),
	getLesson: vi.fn(),
	toggle: vi.fn(),
	findFirst: vi.fn(),
	insert: vi.fn(),
	update: vi.fn(),
	send: vi.fn(),
	canComplete: vi.fn(),
}))

vi.mock('next/headers', () => ({ cookies: mocks.cookies }))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {
		getLessonProgressForUser: mocks.getLessonProgress,
		toggleLessonProgressForUser: mocks.toggle,
	},
	db: {
		query: { resourceProgress: { findFirst: mocks.findFirst } },
		insert: mocks.insert,
		update: mocks.update,
	},
}))
vi.mock('@/lib/find-or-create-user', () => ({
	findOrCreateUserWithPersonalOrg: mocks.findOrCreateUser,
}))
vi.mock('@/lib/lesson-completion-access.server', () => ({
	canCompleteLesson: mocks.canComplete,
}))
vi.mock('@/lib/lesson-read-query', () => ({ getLesson: mocks.getLesson }))
vi.mock('@/lib/required-module-progress-query', () => ({
	getRequiredModuleProgressForUser: mocks.getModuleProgress,
}))
vi.mock('@/lib/resources/get-next-resource', () => ({ getNextResource: vi.fn() }))
vi.mock('@/inngest/send-with-retry', () => ({ sendWithRetry: mocks.send }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('@/server/logger', () => ({
	getLogContext: () => undefined,
	log: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock('@/server/perf', () => ({
	measureIfSlow: ({ operation }: { operation: () => unknown }) => operation(),
}))

import { getPlaybackPositionForResource } from '@/lib/progress'
import { createTRPCContext } from '@/trpc/api/trpc'

import { progressRouter } from './progress'

const lesson = { id: 'lesson-1', slug: 'lesson-one' }
const progress = { resourceId: lesson.id, completedAt: new Date() }
const moduleProgress = {
	completedLessons: [],
	nextResource: null,
	percentCompleted: 0,
	completedLessonsCount: 0,
	totalLessonsCount: 0,
}

async function caller() {
	return progressRouter.createCaller(
		await createTRPCContext({ headers: new Headers() }),
	)
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.auth.mockResolvedValue({ session: null })
	mocks.getLesson.mockResolvedValue(lesson)
	mocks.findFirst.mockResolvedValue(undefined)
	mocks.canComplete.mockResolvedValue(true)
})

describe('progress session boundary', () => {
	it('returns empty progress without consulting request cookies or reading storage', async () => {
		const api = await caller()
		const results = await Promise.all([
			api.get(),
			api.moduleProgress({ moduleIdOrSlug: 'module-1' }),
			getPlaybackPositionForResource(lesson.id),
		])

		expect(results).toEqual([[], moduleProgress, null])
		expect(mocks.cookies).not.toHaveBeenCalled()
		expect(mocks.getLessonProgress).not.toHaveBeenCalled()
		expect(mocks.getModuleProgress).not.toHaveBeenCalled()
		expect(mocks.findFirst).not.toHaveBeenCalled()
	})

	it('does not look up lessons, persist progress or emit events when signed out', async () => {
		const api = await caller()
		const results = await Promise.all([
			api.toggle({ lessonSlug: lesson.slug }),
			api.setCompleted({ resourceId: lesson.id, isCompleted: true }),
			api.add({ resourceId: lesson.id }),
			api.setPlaybackPosition({ resourceId: lesson.id, positionSeconds: 20 }),
		])

		expect(results).toEqual([null, null, null, null])
		expect(mocks.getLesson).not.toHaveBeenCalled()
		expect(mocks.toggle).not.toHaveBeenCalled()
		expect(mocks.insert).not.toHaveBeenCalled()
		expect(mocks.update).not.toHaveBeenCalled()
		expect(mocks.send).not.toHaveBeenCalled()
	})

	it('does not resolve or provision an account from request cookies for a signed-out caller', async () => {
		const api = await caller()
		await api.get()
		await api.toggle({ lessonSlug: lesson.slug })
		await api.add({ resourceId: lesson.id })

		expect(mocks.cookies).not.toHaveBeenCalled()
		expect(mocks.findOrCreateUser).not.toHaveBeenCalled()
	})

	it('reads and writes progress for the signed-in account', async () => {
		const user = { id: 'member-1' }
		mocks.auth.mockResolvedValue({ session: { user } })
		mocks.getLessonProgress.mockResolvedValue([progress])
		mocks.getModuleProgress.mockResolvedValue({
			...moduleProgress,
			percentCompleted: 100,
		})
		mocks.toggle.mockResolvedValue(progress)
		const api = await caller()

		expect(await api.get()).toEqual([progress])
		expect(
			await api.moduleProgress({ moduleIdOrSlug: 'module-1' }),
		).toMatchObject({ percentCompleted: 100 })
		expect(await api.toggle({ lessonSlug: lesson.slug })).toEqual(progress)
		expect(mocks.getLessonProgress).toHaveBeenCalledWith(user.id)
		expect(mocks.getModuleProgress).toHaveBeenCalledWith(user.id, 'module-1')
		expect(mocks.toggle).toHaveBeenCalledWith({ userId: user.id, lessonId: lesson.id })
		expect(mocks.send).toHaveBeenCalledOnce()
		expect(mocks.cookies).not.toHaveBeenCalled()
		expect(mocks.findOrCreateUser).not.toHaveBeenCalled()
	})
})

describe('marking a lesson that does not open', () => {
	beforeEach(() => {
		mocks.auth.mockResolvedValue({ session: { user: { id: 'member-1' } } })
		mocks.canComplete.mockResolvedValue(false)
		mocks.toggle.mockResolvedValue({ ...progress, completedAt: null })
	})

	it('saves and sends nothing, whichever way it is asked', async () => {
		const api = await caller()
		expect(
			await Promise.all([
				api.toggle({ lessonSlug: lesson.slug }),
				api.setCompleted({ resourceId: lesson.id, isCompleted: true }),
				api.add({ resourceId: lesson.id }),
			]),
		).toEqual([null, null, null])
		expect(mocks.canComplete.mock.calls).toEqual([
			[lesson.id],
			[lesson.id],
			[lesson.id],
		])
		expect(mocks.toggle).not.toHaveBeenCalled()
		expect(mocks.insert).not.toHaveBeenCalled()
		expect(mocks.update).not.toHaveBeenCalled()
		expect(mocks.send).not.toHaveBeenCalled()
	})

	it('still toggles a finished lesson back', async () => {
		mocks.findFirst.mockResolvedValue({ completedAt: new Date() })
		const api = await caller()
		await api.toggle({ lessonSlug: lesson.slug })
		expect(mocks.toggle).toHaveBeenCalledOnce()
	})
})
