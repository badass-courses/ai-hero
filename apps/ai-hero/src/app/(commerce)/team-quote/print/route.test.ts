import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from './route'

const deps = vi.hoisted(() => ({
	now: vi.fn(() => new Date('2026-12-21T20:00:00Z')),
	loadProduct: vi.fn(),
	price: vi.fn(),
	buyer: vi.fn(),
	createInvoice: vi.fn(),
	sendConfirmation: vi.fn(),
}))
vi.mock('@/lib/team-invoice/team-invoice-server', () => ({
	teamInvoiceServerDeps: () => ({
		...deps,
		priceSource: () => ({ price: deps.price }),
	}),
}))

const url = 'https://example.test/team-quote/print'
const request = (companyName: string, seats = '5') =>
	new Request(url, {
		method: 'POST',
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

beforeEach(() => {
	vi.clearAllMocks()
	deps.loadProduct.mockResolvedValue(product)
	deps.price.mockResolvedValue({
		kind: 'priced',
		source: 'app-bulk',
		unitAmount: 14_900,
		amount: 74_500,
		policy: 'app-sale:fixed',
	})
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
			'AI Hero · Skill Recordings Inc.',
			'AI Coding Crash Course',
			'December 21, 2026 at 11:59 PM',
			'AIH-',
			'$149.00',
			'$745.00',
			'USD',
			'Print / Save as PDF',
			'@media print',
		]) {
			expect(html).toContain(text)
		}
		expect(deps.price).toHaveBeenCalledWith({
			productId: 'product-ma254',
			quantity: 5,
			listUnitAmount: 29_900,
			existingSeats: 0,
		})
		expect(deps.buyer).not.toHaveBeenCalled()
		expect(deps.createInvoice).not.toHaveBeenCalled()
		expect(deps.sendConfirmation).not.toHaveBeenCalled()
	})

	it.each([
		['<svg onload=alert(1)>', '5'],
		['Example Co', '1'],
		['Example Co', '101'],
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

	it('does not print an already expired sale quote at the exclusive boundary', async () => {
		deps.now
			.mockReturnValueOnce(new Date('2026-12-22T07:59:59.999Z'))
			.mockReturnValueOnce(new Date('2026-12-22T08:00:00.000Z'))
		expect((await POST(request('Example Co'))).status).toBe(503)
	})
})
