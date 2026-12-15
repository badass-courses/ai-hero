import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { completeSkillsCourseSignup } from './skills-course-signup'

const subscriber = (state: string) =>
	({
		id: 123,
		state,
		email_address: 'reader@example.com',
	}) as any

describe('completeSkillsCourseSignup', () => {
	const assign = vi.fn()
	const push = vi.fn()

	beforeEach(() => {
		vi.clearAllMocks()
		vi.stubGlobal('window', { location: { assign } })
	})

	afterEach(() => {
		vi.unstubAllGlobals()
	})

	it('sends an active subscriber to the course variant of /confirm', () => {
		const onEnrolled = vi.fn()
		completeSkillsCourseSignup(subscriber('active'), { push }, onEnrolled)

		expect(onEnrolled).toHaveBeenCalledOnce()
		const url = push.mock.calls[0]?.[0] as string
		// `flow=course` is the whole point: without it the page promises a
		// confirmation-link email the course flow never sends.
		expect(url).toContain('/confirm?')
		expect(url).toContain('flow=course')
		expect(new URL(url, 'https://example.test').searchParams).toEqual(
			new URLSearchParams({ email: 'reader@example.com', flow: 'course' }),
		)
	})

	it('sends a drovr double opt-in signup to the plain check-your-email /confirm', () => {
		const onEnrolled = vi.fn()
		completeSkillsCourseSignup(
			{ state: 'awaiting-confirmation', email_address: 'reader@example.com' } as any,
			{ push },
			onEnrolled,
		)

		expect(assign).not.toHaveBeenCalled()
		expect(onEnrolled).not.toHaveBeenCalled()
		const url = push.mock.calls[0]?.[0] as string
		expect(url).toContain('/confirm?')
		expect(url).not.toContain('flow=course')
		expect(url).not.toContain('ck_subscriber_id')
	})

	it('keeps an inactive subscriber on AI Hero without a stale Kit id', () => {
		const onEnrolled = vi.fn()
		completeSkillsCourseSignup(subscriber('inactive'), { push }, onEnrolled)

		expect(assign).not.toHaveBeenCalled()
		expect(push).toHaveBeenCalledWith('/confirm')
		expect(onEnrolled).not.toHaveBeenCalled()
	})

	it('does nothing without a subscriber', () => {
		completeSkillsCourseSignup(undefined, { push })

		expect(push).not.toHaveBeenCalled()
		expect(assign).not.toHaveBeenCalled()
	})
})
