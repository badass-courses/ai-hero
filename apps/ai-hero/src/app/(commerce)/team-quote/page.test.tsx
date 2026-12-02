import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import TeamQuotePage from './page'

vi.mock('@/components/layout-client', () => ({
	default: ({ children }: React.PropsWithChildren) => children,
}))

it('renders a native quote form with only company and seats, and a link back to the invoice band', () => {
	const html = renderToStaticMarkup(<TeamQuotePage />)
	expect(html).toMatch(
		/<form(?=[^>]*method="post")(?=[^>]*action="\/team-quote\/print")/,
	)
	expect(html).toContain('name="companyName"')
	expect(html).toContain('name="seats"')
	expect(html).toContain('min="2"')
	expect(html).not.toContain('max="100"')
	expect(html).not.toContain('name="email"')
	expect(html).toContain(
		'href="/workshops/ai-coding-crash-course/for-teams#invoice"',
	)
})
