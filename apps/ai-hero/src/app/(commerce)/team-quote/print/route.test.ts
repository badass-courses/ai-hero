import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from './route'

const deps = vi.hoisted(() => ({
	now: vi.fn(() => new Date('2026-12-21T20:00:00Z')),
	loadProduct: vi.fn(),
	price: vi.fn(),
	rateLimitIp: vi.fn(),
	invoicingEnabled: vi.fn(),
	buyer: vi.fn(),
	createInvoice: vi.fn(),
	sendConfirmation: vi.fn(),
}))
vi.mock('@/lib/team-invoice/team-invoice-server', () => ({
	teamQuoteServerDeps: () => ({
		...deps,
		priceSource: () => ({ price: deps.price }),
	}),
}))

const url = 'https://example.test/team-quote/print'
const request = (companyName: string, seats = '5') =>
	new Request(url, {
		method: 'POST',
		headers: { 'x-forwarded-for': '203.0.113.10, 192.0.2.10' },
		body: new URLSearchParams({ companyName, seats }),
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
