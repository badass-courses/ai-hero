import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { drovrReaderFixture } from '@/lib/analytics/newsletter-engaged-readers.fixtures'
import { NewsletterEngagedReadersPanel } from './newsletter-engaged-readers-panel'

const { useQuery } = vi.hoisted(() => ({ useQuery: vi.fn() }))
vi.mock('@tanstack/react-query', () => ({ useQuery }))

it('shows each window and labels partial and unknown instead of their numeric values', () => {
	const data = drovrReaderFixture()
	data.windows[1]!.prior = {
		...data.windows[1]!.prior,
		status: 'unknown',
		readers: 987,
	}
	useQuery.mockReturnValue({ data })
	const html = renderToStaticMarkup(<NewsletterEngagedReadersPanel />)
	expect(html.match(/<tr>.*?<\/tr>|<tr [^>]+>.*?<\/tr>/g)).toEqual([
		expect.stringContaining('Current'),
		expect.stringMatching(/7 days<\/th><td>12<\/td><td>7<\/td>/),
		expect.stringMatching(/30 days<\/th><td>35<\/td><td>Unknown<\/td>/),
		expect.stringMatching(/90 days<\/th><td>Partial<\/td><td>Partial<\/td>/),
	])
	expect(html).not.toContain('987')
})

it('shows an unavailable read without a table of counts', () => {
	useQuery.mockReturnValue({ isError: true })
	const html = renderToStaticMarkup(<NewsletterEngagedReadersPanel />)
	expect(html).toContain('No count is known.')
	expect(html).not.toContain('<table')
})
