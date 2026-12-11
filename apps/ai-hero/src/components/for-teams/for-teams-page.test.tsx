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

const sale = {
	perSeat: '$149',
	fiveSeats: '$745',
	lastDay: 'December 21',
	requestBy: '11:59pm PT on December 21',
}

const renderSale = (
	props: Partial<React.ComponentProps<typeof ForTeamsPage>> = {},
) =>
	renderToStaticMarkup(
		<ForTeamsPage
			backHref="/workshops/ai-coding-crash-course"
			title="AI Coding Crash Course"
			story={null}
			seats={<div>Seat card</div>}
			invoice={{ productId: 'product-ma254', mode: 'invoice' }}
			quoteHref="/team-quote"
			location="/workshops/ai-coding-crash-course/for-teams"
			source="ai-coding-crash-course"
			sale={sale}
			{...props}
		/>,
	)

const text = (html: string) => html.replace(/<[^>]+>/g, '')

it('puts the sale terms and direct quote and invoice links by the first buttons', () => {
	const html = renderSale()
	const terms = html.match(/<p data-sale-terms=""[^>]*>(.*?)<\/p>/)?.[1]
	expect(terms).toBeDefined()
	expect(text(terms!)).toBe(
		'$149 USD per seat through December 21. Five seats cost $745. Get a printable quote without an email address, or request an invoice for 2–100 seats.',
	)
	expect(terms).toMatch(/<a href="\/team-quote"[^>]*>Get a printable quote<\/a>/)
	expect(terms).toMatch(/<a href="#invoice"[^>]*>request an invoice<\/a>/)
	// Inside the hero, before the story.
	expect(html.indexOf('data-sale-terms')).toBeLessThan(html.indexOf('</header>'))
	expect(html).toMatch(/Over 100 seats or custom terms\?\s*<a[^>]*href="#contact"[^>]*>Talk to us<\/a>/)
})

it('drops the volume pricing claim during the sale and keeps it otherwise', () => {
	expect(renderSale()).not.toMatch(/Volume pricing/i)
	expect(renderSale({ sale: null })).toContain(
		'Volume pricing from five seats, applied in the cart',
	)
	expect(renderSale({ sale: null })).not.toContain('data-sale-terms')
})

it('states what secures the sale price on an invoice', () => {
	const html = renderSale()
	const terms = html.match(/<p data-sale-invoice-terms=""[^>]*>(.*?)<\/p>/)?.[1]
	expect(html.indexOf('data-sale-invoice-terms')).toBeGreaterThan(
		html.indexOf('id="invoice"'),
	)
	expect(text(terms!)).toBe(
		'Send the request by 11:59pm PT on December 21 to get $149 USD per seat. Your billing contact confirms it by email, and seats are ready to assign once the invoice is paid. A quote alone does not request an invoice.',
	)
	expect(
		renderSale({
			invoice: { productId: 'product-ma254', mode: 'request' },
		}),
	).not.toContain('data-sale-invoice-terms')
})

it('falls back to the assisted quote when no printable quote is offered', () => {
	const terms = renderSale({ quoteHref: undefined }).match(
		/<p data-sale-terms=""[^>]*>(.*?)<\/p>/,
	)?.[1]
	expect(text(terms!)).toBe(
		'$149 USD per seat through December 21. Five seats cost $745. Ask for a quote, or request an invoice for 2–100 seats.',
	)
	expect(terms).not.toContain('/team-quote')
})
