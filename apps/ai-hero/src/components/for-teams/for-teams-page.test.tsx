import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import { ForTeamsPage } from './for-teams-page'

vi.mock('@/components/layout-client', () => ({
	default: ({ children }: React.PropsWithChildren) => children,
}))
vi.mock('@/components/landing/company-logo-grid', () => ({
	CompanyLogoGrid: () => null,
}))
vi.mock('@/components/team-inquiry/team-inquiry-form', () => ({
	TeamInquiryForm: () => <div>Assisted inquiry</div>,
}))
vi.mock('@/components/team-invoice/team-invoice-form', () => ({
	TeamInvoiceForm: () => <div>Invoice form</div>,
}))

const render = (quoteHref?: string) =>
	renderToStaticMarkup(
		<ForTeamsPage
			backHref="/workshops/ai-coding-crash-course"
			title="AI Coding Crash Course"
			story={null}
			seats={null}
			invoice={{ productId: 'product-ma254', mode: 'invoice' }}
			quoteHref={quoteHref}
			location="/workshops/ai-coding-crash-course/for-teams"
			source="ai-coding-crash-course"
		/>,
	)

it('renders the quote link in the hero and invoice band without losing the assisted inquiry', () => {
	const html = render('/team-quote')
	expect(html).toMatch(
		/<header[^>]*>.*href="\/team-quote"[^>]*>Get a quote for your team<\/a>.*<\/header>/,
	)
	expect(html).toMatch(
		/<section[^>]*id="invoice"[^>]*>.*href="\/team-quote"[^>]*>Get a quote<\/a>/,
	)
	expect(html).toMatch(/Larger team or custom terms\?\s*<a[^>]*href="#contact"[^>]*>Talk to us<\/a>/)
	expect(html).toContain('id="contact"')
	expect(html).toContain('Invoice form')
	expect(html).toContain('Assisted inquiry')
})

it('keeps the hero contact anchor when no public quote is offered', () => {
	const html = render()
	expect(html).toMatch(
		/<header[^>]*>.*href="#contact"[^>]*>Get a quote for your team<\/a>.*<\/header>/,
	)
	expect(html).not.toContain('href="/team-quote"')
})
