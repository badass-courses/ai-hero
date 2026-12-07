import { expect, it, vi } from 'vitest'

import { loadTeamQuoteProduct } from './load-quote-product'

const catalog = () => ({
	getProduct: vi
		.fn()
		.mockResolvedValue({
			id: 'product-ma254',
			status: 1,
			quantityAvailable: -1,
		}),
	getPriceForProduct: vi
		.fn()
		.mockResolvedValue({ id: 'list', status: 1, unitAmount: '299.00' }),
	getMerchantProductForProductId: vi
		.fn()
		.mockResolvedValue({ id: 'mp', status: 1, identifier: 'prod_test' }),
	getMerchantPriceForPriceId: vi
		.fn()
		.mockResolvedValue({ id: 'mprice', status: 1, identifier: 'price_test' }),
	getMerchantPriceForProductId: vi.fn(),
})

it('gets the listed price and active merchant map using only catalog reads', async () => {
	const adapter = catalog()
	await expect(
		loadTeamQuoteProduct(adapter, 'product-ma254'),
	).resolves.toMatchObject({
		listUnitAmount: 29_900,
		heldSeats: 0,
		purchaseCount: 0,
	})
	expect(adapter.getMerchantPriceForPriceId).toHaveBeenCalledWith('mp', 'list')
})

it('declines a limited product rather than reading inventory from Stripe', async () => {
	const adapter = catalog()
	adapter.getProduct.mockResolvedValue({
		id: 'product-ma254',
		status: 1,
		quantityAvailable: 30,
	})
	await expect(
		loadTeamQuoteProduct(adapter, 'product-ma254'),
	).resolves.toBeNull()
	expect(adapter.getMerchantProductForProductId).not.toHaveBeenCalled()
})
