import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import TeamQuotePage from './page'

vi.mock('@/components/layout-client', () => ({
	default: ({ children }: React.PropsWithChildren) => children,
}))

it('defaults to Crash Course and keeps the native quote form and invoice links', async () => {
	const html = renderToStaticMarkup(await TeamQuotePage({}))
	expect(html).toContain('name="product"')
	expect(html).toMatch(
		/<option[^>]*value="crash-course"[^>]*selected=""[^>]*>AI Coding Crash Course/,
	)
	expect(html).toContain('href="/for-your-team#c5-team-invoice"')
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

it('preselects Software Factories from the team hub link', async () => {
	const html = renderToStaticMarkup(
		await TeamQuotePage({
			searchParams: Promise.resolve({ product: 'software-factories' }),
		}),
	)
	expect(html).toMatch(
		/<option[^>]*value="software-factories"[^>]*selected=""[^>]*>Software Factories for Real Engineers/,
	)
})
