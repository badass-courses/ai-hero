import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { CrashCourseClose } from './crash-course-cta'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/lib/workshops-query', () => ({ getCachedMinimalWorkshop: read }))
vi.mock('@/components/c5-sale-switch', () => ({ C5SaleSwitch: () => null }))
vi.mock('@/components/c5-sale-cta', () => ({ C5SaleCta: () => null }))
vi.mock('./team-waitlist', () => ({ TeamWaitlist: () => null }))

it.each([
	['draft', 'public'],
	['published', 'unlisted'],
	['published', 'public'],
])('shows one closing offer for %s / %s', async (state, visibility) => {
	read.mockResolvedValueOnce({
		fields: { state, visibility, forTeamsBody: 'Team page' },
	})
	const html = renderToStaticMarkup(
		<>{await CrashCourseClose({ children: 'Join the waitlist' })}</>,
	)
	if (state === 'published' && visibility === 'public') {
		expect(html).not.toContain('Join the waitlist')
		expect(html).toContain('href="/workshops/ai-coding-crash-course/for-teams"')
		expect(html).toContain('href="/workshops/ai-coding-crash-course"')
	} else {
		expect(html).toBe('Join the waitlist')
	}
})
