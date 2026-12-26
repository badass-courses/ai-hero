import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('./skills-course-restart-actions', () => ({
	resendSkillsCourseLessonOne: vi.fn(),
}))

import {
	LessonOneAnswer,
	type LessonOneResult,
} from './skills-course-restart-button'

const answer = (result: LessonOneResult) =>
	renderToStaticMarkup(<LessonOneAnswer result={result} />)

it('says when lesson one went out, and what was in it', () => {
	const markup = answer({
		state: 'already-sent',
		sentAt: '2026-12-03T10:00:00Z',
	})
	expect(markup).toContain('Lesson 1 already went out on December 3.')
	expect(markup).toContain('spam or Promotions folder')
	expect(markup).toContain('npx skills@latest add mattpocock/skills')
	expect(markup).not.toContain('on its way')
})

it('lists every lesson once the course has finished', () => {
	const markup = answer({ state: 'finished' })
	expect(markup).toContain('Your course has already finished.')
	expect(markup.match(/<li/g)).toHaveLength(7)
	expect(markup).not.toContain('on its way')
})

it('promises lesson one only when it was asked for', () => {
	expect(answer({ state: 'sent' })).toContain('Lesson one is on its way.')
	expect(answer({ state: 'error' })).toContain('Please try again.')
})
