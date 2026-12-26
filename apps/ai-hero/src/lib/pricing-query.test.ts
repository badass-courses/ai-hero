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
		id: 'product-ma254',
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
		{ ...product, id: 'other' },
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

describe('the product the workshops page offers', () => {
	const sold = (id: string, type: string, fields = {}) => ({
		id,
		type,
		status: 1,
		fields: { slug: id, visibility: 'public', state: 'published', ...fields },
		quantityAvailable: -1,
		resources: [],
	})
	const closed = sold('product-1', 'cohort', {
		openEnrollment: '2026-01-01T00:00:00.000Z',
		closeEnrollment: '2026-01-31T00:00:00.000Z',
	})
	const other = sold('product-2', 'self-paced')
	const crashCourse = sold('product-ma254', 'self-paced')
	const offered = async (products: unknown[]) => {
		mocks.getProducts.mockResolvedValue(products)
		mocks.commerce.mockResolvedValue({ products: [] })
		mocks.getProduct.mockResolvedValue({ quantityAvailable: -1 })
		mocks.formatPricesForProduct.mockResolvedValue({ calculatedPrice: 299 })
		return (await getPublicPricingProps())?.product.id
	}

	it('is the Crash Course, wherever it comes in the list', async () => {
		expect(await offered([closed, other, crashCourse])).toBe('product-ma254')
	})

	it('is nothing while the Crash Course is not on sale', async () => {
		for (const fields of [
			{ visibility: 'unlisted' },
			{ state: 'draft' },
			{ openEnrollment: '2099-01-01T00:00:00.000Z' },
		])
			expect(
				await offered([closed, other, sold('product-ma254', 'self-paced', fields)]),
			).toBeUndefined()
		expect(await offered([closed, other])).toBeUndefined()
	})

	it('goes when enrollment closes while the price is cached', async () => {
		vi.useFakeTimers({ now: new Date('2026-01-30T23:59:59.000Z') })
		try {
			mocks.formatPricesForProduct.mockImplementationOnce(async () => {
				vi.setSystemTime(new Date('2026-01-31T00:00:01.000Z'))
				return { calculatedPrice: 299 }
			})
			mocks.getProducts.mockResolvedValue([{ ...closed, id: 'product-ma254' }])
			mocks.commerce.mockResolvedValue({ products: [] })
			mocks.getProduct.mockResolvedValue({ quantityAvailable: -1 })
			expect(await getPublicPricingProps()).toBeNull()
		} finally {
			vi.useRealTimers()
		}
	})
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
