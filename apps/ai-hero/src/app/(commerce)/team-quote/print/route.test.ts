import { beforeEach, describe, expect, it, vi } from 'vitest'

import { syntheticPolicy } from '@/lib/c5-pricing/synthetic-policy.test-fixture'
import {
	enginePriceSource,
	teamPriceSourceFor,
} from '@/lib/team-invoice/team-price-source'
import { price } from '@ai-hero/front-desk-support/pricing'

import { POST } from './route'

const deps = vi.hoisted(() => ({
	now: vi.fn(() => new Date('2026-12-21T20:00:00Z')),
	loadProduct: vi.fn(),
	price: vi.fn(),
	priceSource: vi.fn(),
	rateLimitIp: vi.fn(),
	invoicingEnabled: vi.fn(),
	buyer: vi.fn(),
	createInvoice: vi.fn(),
	sendConfirmation: vi.fn(),
}))
vi.mock('@/lib/team-invoice/team-invoice-server', () => ({
	teamQuoteServerDeps: () => deps,
}))

const url = 'https://example.test/team-quote/print'
const request = (companyName: string, seats = '5', course?: string) =>
	new Request(url, {
		method: 'POST',
		headers: { 'x-forwarded-for': '203.0.113.10, 192.0.2.10' },
		body: new URLSearchParams({
			companyName,
			seats,
			...(course !== undefined && { product: course }),
		}),
	})
const product = {
	product: {
		id: 'product-ma254',
		name: 'AI Coding Crash Course',
		type: 'self-paced',
		status: 1,
		fields: { state: 'published', visibility: 'public' },
	},
	purchaseCount: 0,
	heldSeats: 0,
	listUnitAmount: 29_900,
}

const salePrice = {
	kind: 'priced',
	source: 'app-bulk',
	unitAmount: 14_900,
	amount: 74_500,
	policy: 'app-sale:fixed',
	fixedSale: {
		couponId: 'default-sale',
		expiresAt: '2026-12-22T08:00:00.000Z',
		perSeatOff: 15_000,
	},
}

beforeEach(() => {
	vi.clearAllMocks()
	deps.now.mockReturnValue(new Date('2026-12-21T20:00:00Z'))
	deps.rateLimitIp.mockResolvedValue(true)
	deps.invoicingEnabled.mockReturnValue(true)
	deps.loadProduct.mockResolvedValue(product)
	deps.priceSource.mockReturnValue({ price: deps.price })
	deps.price.mockResolvedValue(salePrice)
})

describe('printable public team quote', () => {
	it('returns a no-store, printable HTML document with a Pacific valid-through time', async () => {
		const response = await POST(request('Parks & Partners'))
		expect(response.status).toBe(200)
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(response.headers.get('Content-Type')).toContain('text/html')
		expect(response.headers.get('Content-Security-Policy')).toContain(
			"frame-ancestors 'none'",
		)
		expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
		expect(response.headers.get('Location')).toBeNull()
		const html = await response.text()
		for (const text of [
			'Parks &amp; Partners',
			'co Skill Recordings Inc.',
			'3120 Southwest Fwy',
			'Houston, TX 77098',
			'AI Coding Crash Course',
			'Price valid through <time',
			'December 21, 2026 at 11:59 PM</time> Pacific. This quote is not an invoice.',
			'AIH-',
			'$149.00',
			'$745.00',
			'USD',
			'Print / Save as PDF',
			'@media print',
		]) {
			expect(html).toContain(text)
		}
		const printed = html.split('<div class="actions">')[0]!
		expect(printed).toContain(
			'https://www.aihero.dev/workshops/ai-coding-crash-course/for-teams',
		)
		expect(printed).toContain('A quote alone does not hold the price')
		expect(html).toContain('for-teams#seats')
		expect(html).toContain('for-teams?quoteSeats=5#invoice')
		expect(html).not.toMatch(/href="[^"]*Parks/)
		expect(deps.price).toHaveBeenCalledWith({
			productId: 'product-ma254',
			quantity: 5,
			listUnitAmount: 29_900,
			existingSeats: 0,
			at: new Date('2026-12-21T20:00:00Z'),
		})
		expect(deps.rateLimitIp).toHaveBeenCalledWith('203.0.113.10')
		expect(deps.buyer).not.toHaveBeenCalled()
		expect(deps.createInvoice).not.toHaveBeenCalled()
		expect(deps.sendConfirmation).not.toHaveBeenCalled()
	})

	it('keeps the same sale and invoice link for an explicit Crash Course choice', async () => {
		const response = await POST(request('Example Co', '5', 'crash-course'))
		expect(deps.priceSource).toHaveBeenCalledWith('product-ma254')
		const html = await response.text()
		expect(html).toContain('December 21, 2026 at 11:59 PM')
		expect(html).toContain('for-teams?quoteSeats=5#invoice')
		expect(html).toContain('$745.00')
	})

	it.each([
		['<svg onload=alert(1)>', '5'],
		['Example Co', '1'],
		['Example Co', '2.1'],
	])(
		'rejects invalid form values without doing a pricing read',
		async (companyName, seats) => {
			const response = await POST(request(companyName, seats))
			expect(response.status).toBe(400)
			expect(await response.text()).not.toContain('<svg')
			expect(deps.loadProduct).not.toHaveBeenCalled()
		},
	)

	it('offers the assisted inquiry form for 101 seats instead of a validation error', async () => {
		const response = await POST(request('Example Co', '101'))
		expect(response.status).toBe(200)
		const html = await response.text()
		expect(html).toContain('Get a quote for a larger team')
		expect(html).toContain(
			'/workshops/ai-coding-crash-course/for-teams#contact',
		)
		expect(deps.loadProduct).not.toHaveBeenCalled()
	})

	it('rejects an oversized body and ignores values encoded in the URL', async () => {
		const oversized = await POST(request('A'.repeat(2_049)))
		expect(oversized.status).toBe(400)
		const query = await POST(
			new Request(`${url}?companyName=Fake&seats=5`, {
				method: 'POST',
				body: new URLSearchParams(),
			}),
		)
		expect(query.status).toBe(400)
		expect(deps.loadProduct).not.toHaveBeenCalled()
	})

	it('does not print a quote for an ineligible product', async () => {
		deps.loadProduct.mockResolvedValue({
			...product,
			product: { ...product.product, status: 0 },
		})
		expect((await POST(request('Example Co'))).status).toBe(503)
		expect(deps.price).not.toHaveBeenCalled()
	})

	it('blocks quote floods before loading the product', async () => {
		deps.rateLimitIp.mockResolvedValue(false)
		expect((await POST(request('Example Co'))).status).toBe(429)
		expect(deps.loadProduct).not.toHaveBeenCalled()
		expect(deps.price).not.toHaveBeenCalled()
	})

	it('refuses when self-serve invoicing is disabled', async () => {
		deps.invoicingEnabled.mockReturnValue(false)
		expect((await POST(request('Example Co'))).status).toBe(503)
		expect(deps.rateLimitIp).not.toHaveBeenCalled()
		expect(deps.loadProduct).not.toHaveBeenCalled()
	})

	it('re-reads the price if the response would cross the exclusive boundary', async () => {
		const close = new Date('2026-12-22T08:00:00.000Z')
		deps.now
			.mockReturnValue(close)
			.mockReturnValueOnce(new Date(close.getTime() - 1))
		deps.price.mockResolvedValueOnce(salePrice).mockResolvedValueOnce({
			...salePrice,
			unitAmount: 29_900,
			amount: 149_500,
			policy: 'app-bulk:list',
			fixedSale: undefined,
		})
		const response = await POST(request('Example Co'))
		expect(response.status).toBe(200)
		expect(await response.text()).toContain('$1,495.00')
		expect(deps.price).toHaveBeenCalledTimes(2)
	})

	it('uses the coupon’s extended date and updated amount after the old cutoff', async () => {
		deps.now.mockReturnValue(new Date('2026-12-24T20:00:00Z'))
		deps.price.mockResolvedValue({
			...salePrice,
			unitAmount: 15_900,
			amount: 79_500,
			fixedSale: {
				...salePrice.fixedSale,
				perSeatOff: 14_000,
				expiresAt: '2026-12-29T08:00:00.000Z',
			},
		})
		const response = await POST(request('Example Co'))
		expect(response.status).toBe(200)
		const html = await response.text()
		expect(html).toContain('December 28, 2026 at 11:59 PM')
		expect(html).toContain('$159.00')
	})
})

describe('Software Factories team quotes', () => {
	const course = 'software-factories'
	const productId = 'product-s00zs'
	const now = new Date('2031-01-01T20:00:00Z')

	beforeEach(() => {
		deps.now.mockReturnValue(now)
		deps.loadProduct.mockResolvedValue({
			...product,
			product: {
				id: productId,
				status: 1,
				type: 'cohort',
				fields: {
					state: 'published',
					visibility: 'unlisted',
					closeEnrollment: '2030-03-01',
				},
			},
			listUnitAmount: 129_500,
		})
		// Exercise the invoice engine after enrollment, using the public team table.
		const { teamBands } = syntheticPolicy()
		if (!('value' in teamBands)) throw new Error('Missing test bands')
		const policy = syntheticPolicy({
			list: 129_500,
			teamOrdersAfterClose: { value: true, source: 'test:team-after-close' },
			teamBands: {
				...teamBands,
				value: {
					...teamBands.value,
					standard: [
						{ minSeats: 1, percent: 0 },
						{ minSeats: 5, percent: 15 },
						{ minSeats: 10, percent: 25 },
						{ minSeats: 30, percent: 35 },
					],
				},
			},
		})
		const engine = enginePriceSource({
			policy: async () => ({
				ok: true,
				value: { version: policy.version, policy },
			}),
			quotes: async () => {
				throw new Error('Unexpected buyer lookup')
			},
			price,
			now: () => now,
			disabled: () => false,
		})
		deps.priceSource.mockImplementation((id: string) =>
			teamPriceSourceFor(id, { engine, appBulk: { price: deps.price } }),
		)
	})

	it.each([
		[2, '$1,295.00', '$2,590.00'],
		[4, '$1,295.00', '$5,180.00'],
		[5, '$1,100.75', '$5,503.75'],
		[9, '$1,100.75', '$9,906.75'],
		[10, '$971.25', '$9,712.50'],
		[29, '$971.25', '$28,166.25'],
		[30, '$841.75', '$25,252.50'],
		[100, '$841.75', '$84,175.00'],
	] as const)(
		'prints the standard band for %i seats',
		async (seats, unit, total) => {
			const response = await POST(request('Example Co', String(seats), course))
			expect(response.status).toBe(200)
			expect(deps.invoicingEnabled).toHaveBeenCalledWith(productId)
			expect(deps.loadProduct).toHaveBeenCalledWith(productId)
			expect(deps.priceSource).toHaveBeenCalledWith(productId)
			expect(deps.price).not.toHaveBeenCalled()
			const html = await response.text()
			expect(html).toContain('Software Factories for Real Engineers')
			expect(html).toContain(unit)
			expect(html).toContain(total)
			expect(html).toContain('January 8, 2031 at 12:00 PM')
			expect(html).toContain(
				'https://www.aihero.dev/for-your-team#software-factories',
			)
			expect(html).toContain('href="/for-your-team#c5-team-invoice"')
			expect(html).toContain('href="/team-quote?product=software-factories"')
			expect(html).toContain('To request a Net 30 invoice, visit')
			expect(html).not.toMatch(
				/crash.course|December 21|sale ends|pay by card|Buy team seats/i,
			)
		},
	)

	it('offers assisted pricing above 100 seats and keeps the course on retry', async () => {
		const large = await POST(request('Example Co', '101', course))
		expect(await large.text()).toContain('href="/for-your-team#contact"')
		const single = await POST(request('Example Co', '1', course))
		expect(single.status).toBe(400)
		expect(await single.text()).toContain(
			'/team-quote?product=software-factories',
		)
		expect(deps.loadProduct).not.toHaveBeenCalled()
	})

	it('refuses a mismatched catalog product or an app sale instead of an engine price', async () => {
		deps.loadProduct.mockResolvedValueOnce(product)
		expect((await POST(request('Example Co', '5', course))).status).toBe(503)
		deps.priceSource.mockReturnValueOnce({ price: deps.price })
		expect((await POST(request('Example Co', '5', course))).status).toBe(503)
	})

	it('preserves the selected product on dependency exceptions', async () => {
		deps.loadProduct.mockRejectedValueOnce(new Error('boom'))
		const response = await POST(request('Example Co', '5', course))
		expect(response.status).toBe(503)
		expect(await response.text()).toContain(
			'href="/team-quote?product=software-factories"',
		)
	})

	it.each(['', 'other', 'product-s00zs'])(
		'rejects unknown selections before pricing (%s)',
		async (value) => {
			expect((await POST(request('Example Co', '5', value))).status).toBe(400)
			expect(deps.loadProduct).not.toHaveBeenCalled()
		},
	)
})
