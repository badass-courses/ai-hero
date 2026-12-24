import * as React from 'react'
import { readFile } from 'node:fs/promises'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: 'unauthenticated', data: null }),
}))

const sale = vi.hoisted(() => ({ active: false }))
vi.mock('@/components/c5-sale-switch', () => ({
	C5SaleSwitch: ({
		children,
		fallback,
	}: {
		children: React.ReactNode
		fallback: React.ReactNode
	}) => (sale.active ? children : fallback),
}))
beforeEach(() => {
	sale.active = false
})

vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@/components/landing/company-logo-grid', () => ({
	CompanyLogoGrid: () => null,
}))
vi.mock('@/components/cld-image', () => ({ CldImage: () => null }))
vi.mock('@/components/landing/hero-shader', () => ({ HeroShader: () => null }))
vi.mock('@/components/pricing/pricing-inline', () => ({
	PricingInline: () => null,
}))
vi.mock('@/components/team-inquiry/team-inquiry-form', () => ({
	TeamInquiryForm: ({ defaultIntent }: { defaultIntent: string }) => (
		<div data-quote-form="" data-intent={defaultIntent} />
	),
}))
vi.mock('@/components/team-invoice/team-invoice-form', () => ({
	TeamInvoiceForm: ({ productId }: { productId: string }) => (
		<div data-invoice-product={productId} />
	),
}))
vi.mock('@/lib/cohorts-query', () => ({ getCachedCohort: async () => null }))
vi.mock('@/lib/workshops-query', () => ({
	getCachedMinimalWorkshop: async () => ({
		fields: { forTeamsBody: 'Team story' },
	}),
}))
vi.mock('@/env.mjs', () => ({ env: { NEXT_PUBLIC_URL: 'http://localhost' } }))
vi.mock(
	'../../(content)/workshops/_components/workshop-public-pricing-server',
	() => ({
		PublicWorkshopPricing: ({ children }: any) =>
			children({
				allowPurchase: true,
				product: { price: { unitAmount: 299 } },
				defaultCoupon: {
					status: 1,
					restrictedToProductId: 'product-ma254',
					default: true,
					maxUses: -1,
					amountDiscount: 15000,
					percentageDiscount: null,
					expires: '2026-12-22T07:59:59.999Z',
				},
			}),
	}),
)

import TeamPage, { dynamic, revalidate } from './page'

const render = async () => renderToStaticMarkup(await TeamPage())

describe('team hub C5 card', () => {
	it('keeps the launch page static with its existing ISR window', () => {
		expect(dynamic).toBe('force-static')
		expect(revalidate).toBe(3600)
	})
	it('puts the live cohort team destination ahead of the catalog during enrollment', async () => {
		sale.active = true
		const html = await render()
		expect(html).toContain('href="/s/c5-site-cta"')
		expect(html).not.toContain(
			'href="/cohorts/software-factories-for-real-engineers-xdy1m/for-teams"',
		)
		expect(html).toContain('Join with your team')
	})
	it('keeps Software Factories always open with org pricing, Org License, and Training Partners links', async () => {
		const html = await render()
		expect(html).not.toContain('<details')
		expect(html).toContain('id="software-factories"')
		expect(html).toContain('AI Coding Crash Course')
		expect(html).toContain('AI Coding for Real Engineers')
		expect(html).toContain('Software Factories for Real Engineers')
		expect(html).toContain('Annual Organization License')
		expect(html).toContain('href="/training-partners"')
		expect(html).toContain('inovex in Europe and This Dot Labs outside Europe')
		expect(html).not.toContain('November 9, 2026')
		for (const text of [
			'1 to 4',
			'$1,295.00',
			'5 to 9',
			'15%',
			'$1,100.75',
			'10 to 29',
			'25%',
			'$971.25',
			'30+',
			'35%',
			'$841.75',
		]) {
			expect(html).toContain(text)
		}
		// The early ladder ended 2026-11-03 08:00Z; checkout charges the standard bands.
		for (const stale of ['$906.50', '$712.25', 'November 2, 2026']) {
			expect(html).not.toContain(stale)
		}
		expect(html).not.toContain('—')
	})

	it('links directly to Crash Course procurement without promising a second discount', async () => {
		const html = await render()
		expect(html).not.toMatch(/volume pricing/i)
		expect(html).toContain('through December 21. Five seats cost $745.')
		expect(html).toContain('href="/team-quote"')
		expect(html).toContain(
			'href="/workshops/ai-coding-crash-course/for-teams#invoice"',
		)
		expect(html.indexOf('href="/team-quote"')).toBeLessThan(
			html.indexOf('id="offer-c5"'),
		)
	})

	it('connects C5 seats, the existing invoice form, email, quote form and manual team credit', async () => {
		const html = await render()
		expect(html).toContain('with printable quotes for 2 to 100 seats')
		const section = html
			.split('id="software-factories"')[1]
			?.split('</article>')[0]
		expect(section).toMatch(
			/href="\/team-quote\?product=software-factories"[^>]*>Get a printable quote/,
		)
		expect(html).toContain('href="#c5-team-invoice"')
		expect(html).toContain('data-invoice-product="product-s00zs"')
		expect(html).toContain('href="mailto:team@aihero.dev"')
		expect(html).toContain('href="#contact"')
		expect(html).toContain('data-quote-form=""')
		expect(html).toContain('data-intent="self_paced_seats"')
		expect(html).toContain('Already bought Crash Course team seats')
		expect(html).toContain('That credit is handled manually.')
	})

	it('offers card checkout only while C5 is on sale, and the invoice always', async () => {
		const card = 'productId=product-s00zs'
		const invoice = 'data-invoice-product="product-s00zs"'
		const closed = await render()
		expect(closed).not.toContain(card)
		expect(closed).toMatch(/href="#c5-team-invoice"[^>]*>Pay by invoice</)
		expect(closed).toContain(invoice)

		sale.active = true
		const open = await render()
		expect(open).toContain(card)
		expect(open).not.toContain('Pay by invoice')
		expect(open).toContain(invoice)
	})

	it.each(['preview', 'production', undefined])(
		'renders the checkout cancel URL for %s',
		async (deployment) => {
			sale.active = true
			vi.stubEnv('VERCEL_ENV', deployment ?? '')
			if (deployment === undefined) delete process.env.VERCEL_ENV
			try {
				const html = await render()
				const path = '/for-your-team'
				const expected =
					deployment === 'preview' ? path : `http://localhost${path}`
				expect(html).toContain(`cancelUrl=${encodeURIComponent(expected)}`)
				if (deployment === 'preview')
					expect(html).not.toContain('cancelUrl=http')
			} finally {
				vi.unstubAllEnvs()
			}
		},
	)

	it('redirects the short team address and Software Factories team aliases to the hub', async () => {
		const config = await readFile(
			new URL('../../../../next.config.mjs', import.meta.url),
			'utf8',
		)
		expect(config).toMatch(
			/source: '\/for-teams',\s+destination: '\/for-your-team',\s+permanent: true/,
		)
		for (const alias of [
			'/software-factories-for-real-engineers/for-teams',
			'/cohorts/software-factories-for-real-engineers/for-teams',
		]) {
			expect(config).toMatch(
				new RegExp(
					`source:\\s*'${alias.replaceAll('/', '\\/')}',\\s+destination: '\\/for-your-team#software-factories',\\s+permanent: false`,
				),
			)
		}
	})
})
