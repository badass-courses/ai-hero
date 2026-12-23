import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getPricingData, getPricingProps, getPublicPricingProps } from './pricing-query'

const mocks = vi.hoisted(() => {
	const getSeatsTaken = vi.fn()
	const getProduct = vi.fn()
	const getProducts = vi.fn()
	const commerce = vi.fn()
	const getPurchase = vi.fn()
	const formatPricesForProduct = vi.fn()
	return {
		getSeatsTaken,
		getProduct,
		getProducts,
		commerce,
		getPurchase,
		formatPricesForProduct,
	}
})

vi.mock('./seats-taken-query', async (importActual) => ({
	...(await importActual<typeof import('./seats-taken-query')>()),
	getSeatsTaken: mocks.getSeatsTaken,
}))

vi.mock('@/db', () => ({
	courseBuilderAdapter: {
		getProduct: mocks.getProduct,
		getPurchase: mocks.getPurchase,
	},
}))

vi.mock('@/server/auth', () => ({
	getServerAuthSession: vi.fn(),
}))

vi.mock('next/headers', () => ({
	headers: async () => new Headers(),
}))

vi.mock('next/cache', () => ({
	unstable_cache: (fn: unknown) => fn,
}))

vi.mock('@coursebuilder/commerce', () => ({
	formatPricesForProduct: mocks.formatPricesForProduct,
}))

vi.mock('@coursebuilder/commerce/props-for-commerce', () => ({
	propsForCommerce: mocks.commerce,
}))

vi.mock('./products-query', () => ({
	getProducts: mocks.getProducts,
}))

it('keeps the purchased link without sending workshop index product graphs', async () => {
	const product = {
		id: 'ticket',
		status: 1,
		fields: { slug: 'ticket', visibility: 'public', state: 'published' },
		quantityAvailable: -1,
		resources: [
			{
				resource: {
					type: 'event',
					fields: { slug: 'live', location: 'PRIVATE_JOIN' },
				},
			},
		],
	}
	mocks.getProduct.mockResolvedValue(product)
	mocks.getProducts.mockResolvedValue([
		{ ...product, id: 'draft', fields: { ...product.fields, state: 'draft' } },
		{ ...product, id: 'link', fields: { ...product.fields, visibility: 'unlisted' } },
		product,
	])
	mocks.commerce.mockResolvedValue({ products: [product] })
	mocks.formatPricesForProduct.mockResolvedValue({
		...product,
		calculatedPrice: 89,
	})

	const props = await getPublicPricingProps()
	expect(mocks.commerce).toHaveBeenCalledWith(
		expect.objectContaining({ products: [product] }),
		expect.anything(),
	)
	expect(props?.purchasedHref).toBe('/events/live')
	expect(props?.pricingData.formattedPrice?.calculatedPrice).toBe(89)
	expect(JSON.stringify(props)).not.toContain('PRIVATE_JOIN')

	const dynamic = await getPricingProps({})
	const price = await dynamic.pricingDataLoader
	expect(price?.formattedPrice?.calculatedPrice).toBe(89)
	expect(JSON.stringify({ dynamic, price })).not.toContain('PRIVATE_JOIN')
})

describe('getPricingData quantityAvailable', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.formatPricesForProduct.mockResolvedValue({
			upgradeFromPurchaseId: null,
		})
	})

	it('skips the purchase count query entirely for unlimited products', async () => {
		mocks.getProduct.mockResolvedValue({ quantityAvailable: -1 })

		const result = await getPricingData({ productId: 'product-unlimited' })

		expect(result.quantityAvailable).toBe(-1)
		expect(mocks.getSeatsTaken).not.toHaveBeenCalled()
	})

	it('subtracts the seats taken for finite products', async () => {
		mocks.getProduct.mockResolvedValue({ quantityAvailable: 40 })
		mocks.getSeatsTaken.mockResolvedValue(3)

		const result = await getPricingData({ productId: 'product-finite' })

		expect(result.quantityAvailable).toBe(37)
		expect(mocks.getSeatsTaken).toHaveBeenCalledWith('product-finite')
	})

	it('takes nothing off when no seats are taken', async () => {
		mocks.getProduct.mockResolvedValue({ quantityAvailable: 40 })
		mocks.getSeatsTaken.mockResolvedValue(0)

		const result = await getPricingData({ productId: 'product-finite' })

		expect(result.quantityAvailable).toBe(40)
	})

	it('never goes below zero, so an overshoot is sold out and not the -1 unlimited sentinel', async () => {
		for (const [cap, taken] of [
			[40, 40],
			[40, 41],
			[1, 2],
			[1, 50],
		] as const) {
			mocks.getProduct.mockResolvedValue({ quantityAvailable: cap })
			mocks.getSeatsTaken.mockResolvedValue(taken)
			const result = await getPricingData({ productId: 'product-finite' })
			expect(result.quantityAvailable, `${cap}/${taken}`).toBe(0)
		}
	})
})
