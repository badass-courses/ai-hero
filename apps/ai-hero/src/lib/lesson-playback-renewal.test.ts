import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CRASH_COURSE_PREVIEW } from './crash-course-preview'
import { renewLessonPlayback } from './lesson-playback-renewal'

const mocks = vi.hoisted(() => ({
	gate: vi.fn(),
	workshop: vi.fn(),
	lesson: vi.fn(),
	solution: vi.fn(),
	video: vi.fn(),
	sign: vi.fn(),
	emit: vi.fn(),
	signedIn: vi.fn(),
}))
vi.mock('@/server/confirmed-session', () => ({
	isSignedInForSure: mocks.signedIn,
}))
vi.mock('server-only', () => ({}))
vi.mock('@/utils/get-current-ability-rules', () => ({
	getAbilityForResource: mocks.gate,
}))
vi.mock('./workshops-query', () => ({
	getCachedMinimalWorkshop: mocks.workshop,
}))
vi.mock('./lesson-read-query', () => ({
	getCachedLesson: mocks.lesson,
	getExerciseSolution: mocks.solution,
}))
vi.mock('./lesson-video-query', () => ({
	getLessonVideoPlaybackResource: mocks.video,
}))
vi.mock('./signed-lesson-playback', () => ({
	emitSignedPlayback: mocks.emit,
	getSignedLessonPlayback: mocks.sign,
}))

const input = {
	moduleSlug: 'workshop-slug',
	lessonSlug: 'lesson-slug',
	isSolution: false,
	reason: 'before_expiry',
} as const
const lesson = { id: 'lesson-1', type: 'lesson', fields: {} }
const solution = { id: 'solution-1', type: 'solution', fields: {} }
const video = { id: 'video-1', muxPlaybackId: 'public-1' }
const playback = {
	muxPlaybackId: 'signed-1',
	tokens: {
		playback: 'v',
		playbackAllowing480p: 'v-480p',
		thumbnail: 't',
		storyboard: 's',
	},
	signed: {
		assetId: 'asset-1',
		publicPlaybackId: 'public-1',
		expiresAt: 1,
		ttlSeconds: 1,
	},
}

describe('renewing a lesson pass', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.gate.mockResolvedValue({
			canViewLesson: true,
			canViewWorkshop: true,
			lessonId: 'lesson-1',
		})
		mocks.workshop.mockResolvedValue({ id: 'workshop-1' })
		mocks.lesson.mockResolvedValue(lesson)
		mocks.solution.mockResolvedValue({ lesson, solution })
		mocks.video.mockResolvedValue(video)
		mocks.sign.mockResolvedValue(playback)
		mocks.signedIn.mockResolvedValue(false)
	})

	it('goes through the page gate and logs the renewal without the viewer', async () => {
		expect(await renewLessonPlayback(input)).toEqual({ status: 'ok', playback })
		expect(mocks.gate).toHaveBeenCalledWith('lesson-slug', 'workshop-slug')
		// One extra read, and only before a "no".
		expect(mocks.signedIn).not.toHaveBeenCalled()
		expect(mocks.video).toHaveBeenCalledWith('lesson-1')
		expect(mocks.emit.mock.calls).toEqual([
			[
				'video.signed_playback.renewed',
				{ resourceId: 'video-1', reason: 'before_expiry', signed: 1 },
			],
		])
	})

	it('renews a solution through its lesson, as the page does', async () => {
		await renewLessonPlayback({ ...input, isSolution: true })
		expect(mocks.solution).toHaveBeenCalledWith('lesson-1')
		expect(mocks.video).toHaveBeenCalledWith('solution-1')
		expect(mocks.sign).toHaveBeenCalledWith(
			expect.objectContaining({ lessons: [solution, lesson] }),
		)
	})

	it('refuses a viewer without access before reading any video', async () => {
		mocks.gate.mockResolvedValue({ canViewLesson: false })
		expect(await renewLessonPlayback(input)).toEqual({ status: 'refused' })
		expect(mocks.video).not.toHaveBeenCalled()
		expect(mocks.sign).not.toHaveBeenCalled()
		expect(mocks.emit).toHaveBeenCalledWith(
			'video.signed_playback.renewal_refused',
			{ reason: 'no_access' },
		)
	})

	it('does not call a viewer signed out because their session could not be read', async () => {
		mocks.gate.mockResolvedValue({ canViewLesson: false })
		mocks.signedIn.mockRejectedValue(new Error('session table offline'))
		await expect(renewLessonPlayback(input)).rejects.toThrow(
			'session table offline',
		)
		expect(mocks.emit).not.toHaveBeenCalled()
	})

	it('asks again for a viewer who is signed in after all', async () => {
		mocks.gate.mockResolvedValueOnce({ canViewLesson: false })
		mocks.signedIn.mockResolvedValue(true)
		expect(await renewLessonPlayback(input)).toEqual({ status: 'ok', playback })
	})

	it('refuses a signed-in viewer whose access is gone', async () => {
		mocks.gate.mockResolvedValue({ canViewLesson: false })
		mocks.signedIn.mockResolvedValue(true)
		expect(await renewLessonPlayback(input)).toEqual({ status: 'refused' })
		expect(mocks.gate).toHaveBeenCalledTimes(2)
	})

	it('refuses a preview solution the page would not open', async () => {
		mocks.gate.mockResolvedValue({
			canViewLesson: true,
			canViewWorkshop: false,
			lessonId: CRASH_COURSE_PREVIEW.lessonId,
		})
		mocks.workshop.mockResolvedValue({ id: CRASH_COURSE_PREVIEW.workshopId })
		mocks.solution.mockResolvedValue({
			lesson: { ...lesson, id: CRASH_COURSE_PREVIEW.lessonId },
			solution: { ...solution, id: 'another-solution' },
		})
		expect(await renewLessonPlayback({ ...input, isSolution: true })).toEqual({
			status: 'refused',
		})
		expect(mocks.video).not.toHaveBeenCalled()
	})

	it.each([
		['lesson', () => mocks.lesson.mockResolvedValue(null)],
		['video', () => mocks.video.mockResolvedValue(null)],
	])('refuses when the %s is gone', async (_, arrange) => {
		arrange()
		expect(await renewLessonPlayback(input)).toEqual({ status: 'refused' })
	})

	it.each([
		['access', mocks.gate],
		['video', mocks.video],
	])('never turns a failed %s lookup into a refusal', async (_, lookup) => {
		lookup.mockRejectedValue(new Error('database offline'))
		await expect(renewLessonPlayback(input)).rejects.toThrow('database offline')
	})
})
