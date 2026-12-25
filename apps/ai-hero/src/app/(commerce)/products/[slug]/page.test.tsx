import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	product: vi.fn(),
	row: vi.fn(),
	can: vi.fn(),
}))
vi.mock('next/navigation', () => ({
	notFound: () => { throw new Error('not found') },
}))
vi.mock('@/db', () => ({
	db: { query: { products: { findFirst: mocks.row } } },
}))
vi.mock('@/lib/product-data.server', () => ({ getProduct: mocks.product }))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: async () => ({ ability: { can: mocks.can } }),
}))
vi.mock('@/app/(content)/workshops/_components/pricing-widget', () => ({}))
vi.mock('@/lib/pricing-query', () => ({}))
vi.mock('@/lib/purchase-count', () => ({}))
vi.mock('@/lib/coupon-display', () => ({}))
vi.mock('@/lib/structured-data', () => ({}))
vi.mock('@/utils/get-og-image-url-for-resource', () => ({
	getOGImageUrlForResource: () => 'image',
}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing-check-context', () => ({}))
vi.mock('@coursebuilder/ui', () => ({}))

import ProductPage, { generateMetadata } from './page'

const props = {
	params: Promise.resolve({ slug: 'ticket' }),
	searchParams: Promise.resolve({}),
}
const published = { state: 'published', visibility: 'public', slug: 'ticket' }
const hidden = [
	{ status: 0, fields: published },
	{ status: 1, fields: { ...published, state: 'deleted' } },
	{ status: 1, fields: { ...published, state: 'archived' } },
	{ status: 1, fields: { ...published, state: 'draft', visibility: 'unlisted' } },
	{ status: 1, fields: { ...published, visibility: 'private' } },
	{ status: 1, fields: { ...published, visibility: 'unknown' } },
	{ status: 1, fields: { state: 'published' } },
	{ status: 1, fields: { visibility: 'public' } },
]
beforeEach(() => {
	mocks.can.mockReturnValue(false)
	// The adapter defaults missing visibility to unlisted. Only the raw row
	// tells us whether the product was explicitly listed for sale.
	mocks.product.mockResolvedValue({
		id: 'ticket', name: 'Ticket', status: 1, fields: published,
	})
})

it.each(hidden)('404s before rendering either commerce or metadata for %j', async (row) => {
	mocks.row.mockResolvedValue(row)
	await expect(ProductPage(props)).rejects.toThrow('not found')
	await expect(generateMetadata(props)).rejects.toThrow('not found')
})

it.each(hidden)('lets an editor preview %j', async (row) => {
	mocks.row.mockResolvedValue(row)
	mocks.can.mockReturnValue(true)
	expect(await ProductPage(props)).toBeTruthy()
	expect((await generateMetadata(props)).title).toBe('Ticket')
	expect(mocks.can).toHaveBeenCalledWith('update', 'Content')
})

it.each(['public', 'unlisted'])('renders %s direct links', async (visibility) => {
	mocks.row.mockResolvedValue({ status: 1, fields: { ...published, visibility } })
	expect(await ProductPage(props)).toBeTruthy()
	expect((await generateMetadata(props)).title).toBe('Ticket')
})

it('returns not found for a missing product even for an editor', async () => {
	mocks.product.mockResolvedValue(null)
	mocks.can.mockReturnValue(true)
	await expect(ProductPage(props)).rejects.toThrow('not found')
	await expect(generateMetadata(props)).rejects.toThrow('not found')
})
