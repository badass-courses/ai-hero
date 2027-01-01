import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_SUPPORT_EMAIL: 'help@example.test' },
}))
vi.mock('./skills-course-restart-actions', () => ({
	resendSkillsCourseLessonOne: vi.fn(),
}))

import {
	LessonOneAnswer,
	type LessonOneResult,
} from './skills-course-restart-button'

const answer = (result: LessonOneResult) =>
	renderToStaticMarkup(<LessonOneAnswer result={result} />)

const sentOne = (running = true, sentAt = '2026-12-03T10:00:00Z') =>
	answer({ state: 'already-sent', sentAt, running })

it('offers confirmation without promising a restart, or support for delivery stops', () => {
	const stopped = answer({
		state: 'unsubscribed',
		subscribe: vi.fn(),
		pending: false,
	})
	expect(stopped).toContain('Subscribe again')
	const course = answer({
		state: 'unsubscribed',
		courseOnly: true,
		subscribe: vi.fn(),
		pending: false,
	})
	expect(course).toContain(
		'You unsubscribed from this course, so the lessons stopped.',
	)
	expect(course).not.toContain('from our emails')
	expect(course).toContain('Subscribe again')
	const ended = answer({ state: 'course-ended' })
	expect(ended).toContain('npx skills@latest')
	expect(ended).not.toContain('The original emails')
	expect(ended).not.toContain('already finished')
	expect(stopped).not.toContain('restart')
	const blocked = answer({ state: 'undeliverable' })
	expect(blocked).toContain('mailto:help@example.test')
	expect(blocked).not.toContain('Subscribe again')
})

it('says when lesson one went out, and what was in it', () => {
	const markup = sentOne()
	expect(markup).toContain('Lesson 1 already went out on December 3.')
	expect(markup).toContain('spam or Promotions folder')
	expect(markup).toContain('npx skills@latest add mattpocock/skills')
	expect(markup).not.toContain('on its way')
})

it('says the rest are coming only while the course is running', () => {
	expect(sentOne()).toContain('The rest come by themselves.')
	expect(sentOne(false)).not.toContain('come by themselves')
})

it('gives the day where they are', () => {
	const format = vi.spyOn(Intl, 'DateTimeFormat')
	sentOne()
	expect(format.mock.calls[0]![1]!.timeZone).toBeUndefined()
	format.mockRestore()
})

it('lists every lesson once the course has finished', () => {
	const markup = answer({ state: 'finished' })
	expect(markup).toContain('Your course has already finished.')
	expect(markup.match(/<li/g)).toHaveLength(7)
	expect(markup).not.toContain('on its way')
})

it('promises lesson one only when it was asked for', () => {
	expect(answer({ state: 'sent' })).toContain('Lesson one is on its way.')
	expect(answer({ state: 'error' })).toContain(
		'We couldn’t look up lesson one. Please try again.',
	)
})
