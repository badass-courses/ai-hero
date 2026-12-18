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
		/<header[^>]*>.*href="\/team-quote"[^>]*>Print a quote<\/a>.*<\/header>/,
	)
	expect(html).toMatch(
		/<section[^>]*id="invoice"[^>]*>.*href="\/team-quote"[^>]*>Get a quote<\/a>/,
	)
	expect(html).toMatch(
		/Over 100 seats or custom terms\?\s*<a[^>]*href="#contact"[^>]*>Talk to us<\/a>/,
	)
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

it('shows the real price before the actions and gives each buying task one route', () => {
	const hero = renderSale().split('</header>')[0]!
	expect(text(hero)).toContain(
		'$149 USD per seat through December 21. Five seats cost $745.',
	)
	expect(hero.indexOf('data-sale-terms')).toBeLessThan(
		hero.indexOf('href="#seats"'),
	)
	expect(hero.match(/href="\/team-quote"/g)).toHaveLength(1)
	expect(hero).toContain('href="#invoice"')
	expect(hero).toContain('href="#contact"')
	expect(renderSale()).not.toMatch(/Volume pricing/i)
	expect(renderSale({ sale: null, showVolumePricing: false })).not.toMatch(
		/Volume pricing/i,
	)
	expect(renderSale({ sale: null })).not.toContain('data-sale-terms')
	expect(renderSale({ sale: null, quoteHref: undefined })).toContain(
		'Volume pricing from five seats',
	)
})

it('states what secures the sale price on an invoice', () => {
	const html = renderSale()
	const terms = html.match(/<p data-sale-invoice-terms=""[^>]*>(.*?)<\/p>/)?.[1]
	expect(html.indexOf('data-sale-invoice-terms')).toBeGreaterThan(
		html.indexOf('id="invoice"'),
	)
	expect(text(terms!)).toBe(
		'Request an invoice by 11:59pm PT on December 21 to keep the $149 price per seat even if your company pays later. A quote alone won’t hold the price.',
	)
	expect(
		renderSale({
			invoice: { productId: 'product-ma254', mode: 'request' },
		}),
	).not.toContain('data-sale-invoice-terms')
})

it('avoids promising a self-service quote when the route is unavailable', () => {
	const html = renderSale({ quoteHref: undefined })
	expect(html).toContain('href="#contact"')
	expect(html).not.toContain('/team-quote')
	expect(html).not.toContain('Print a quote')
})

it('keeps reporting and upgrade credit under Crash Course seat facts only', () => {
	const seats = renderSale().split('id="seats"')[1]!.split('</section>')[0]!
	const note = seats.split('</ul>')[1]!.split('Seat card')[0]!
	expect(note).toContain(
		'track seat claims and download CSV completion reports',
	)
	expect(note).toContain('href="/team"')
	expect(note).toContain('Unused Crash Course team seats can count toward')
	expect(note).toContain('past team spend can count toward an')
	expect(note).toContain('href="/for-your-team#software-factories"')
	expect(note).toContain('href="/for-your-team#org-license"')
	expect(renderSale({ source: 'another-workshop', sale: null })).not.toContain(
		'CSV completion reports',
	)
})
