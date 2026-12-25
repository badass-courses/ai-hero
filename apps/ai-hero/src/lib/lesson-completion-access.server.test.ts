import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	lesson: vi.fn(),
	workshops: vi.fn(),
	gate: vi.fn(),
	signedIn: vi.fn(),
	warn: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/db', () => {
	const query = {
		from: () => query,
		leftJoin: () => query,
		innerJoin: () => query,
		where: mocks.workshops,
	}
	return {
		db: {
			query: { contentResource: { findFirst: mocks.lesson } },
			selectDistinct: () => query,
		},
	}
})
vi.mock('@/server/logger', () => ({ log: { warn: mocks.warn } }))
vi.mock('@/server/confirmed-session', () => ({
	isSignedInForSure: mocks.signedIn,
}))
vi.mock('@/utils/get-current-ability-rules', () => ({
	getAbilityForResource: mocks.gate,
}))

import { canCompleteLesson } from './lesson-completion-access.server'

/** The lesson page's check: which workshops open the lesson. */
const opensIn = (...workshops: string[]) =>
	mocks.gate.mockImplementation(async (_lesson: string, workshop: string) => ({
		canViewLesson: workshops.includes(workshop),
	}))

beforeEach(() => {
	vi.resetAllMocks()
	mocks.lesson.mockResolvedValue({ id: 'lesson-1' })
	mocks.workshops.mockResolvedValue([{ id: 'course' }, { id: 'bundle' }])
	mocks.signedIn.mockResolvedValue(true)
})

describe('who may mark a lesson complete', () => {
	it.each(['course', 'bundle'])(
		'somebody who can open it in the %s only',
		async (workshop) => {
			opensIn(workshop)
			expect(await canCompleteLesson('lesson-1')).toBe(true)
			expect(mocks.gate).toHaveBeenCalledWith('lesson-1', workshop)
		},
	)

	it('nobody it opens for in no workshop', async () => {
		opensIn()
		expect(await canCompleteLesson('lesson-1')).toBe(false)
	})

	it.each([
		['is not a lesson', () => mocks.lesson.mockResolvedValue(undefined)],
		['is in no workshop', () => mocks.workshops.mockResolvedValue([])],
	])('anybody, when it %s', async (_, arrange) => {
		opensIn()
		arrange()
		expect(await canCompleteLesson('lesson-1')).toBe(true)
		expect(mocks.gate).not.toHaveBeenCalled()
	})

	it('an owner whose session was not read the first time', async () => {
		mocks.workshops.mockResolvedValue([{ id: 'course' }])
		mocks.gate
			.mockResolvedValueOnce({ canViewLesson: false })
			.mockResolvedValueOnce({ canViewLesson: true })
		expect(await canCompleteLesson('lesson-1')).toBe(true)
	})

	it.each([
		['the lesson', () => mocks.lesson.mockRejectedValue(new Error('down'))],
		['the check', () => mocks.gate.mockRejectedValue(new Error('down'))],
		['the session', () => mocks.signedIn.mockRejectedValue(new Error('down'))],
	])('keeps the mark when %s cannot be read', async (_, arrange) => {
		opensIn()
		arrange()
		expect(await canCompleteLesson('lesson-1')).toBe(true)
		expect(mocks.warn).toHaveBeenCalledWith('progress.access_check_failed', {
			resourceId: 'lesson-1',
			error: 'down',
		})
	})
})
