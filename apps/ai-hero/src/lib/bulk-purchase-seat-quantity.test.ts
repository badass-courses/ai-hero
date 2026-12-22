import { describe, expect, it, vi } from 'vitest'
import {
	readSeatQuantity,
	type SeatQuantityStripe,
} from './bulk-purchase-seat-quantity'

type Lines = {
	has_more?: boolean
	data: { quantity?: number | null; amount?: number; price?: unknown }[]
}
function stripe(read: () => Promise<Lines>) {
	const listLineItems = vi.fn(async () => ({ has_more: false, ...(await read()) }))
	const client = {
		checkout: { sessions: { listLineItems } },
		invoices: { listLineItems },
	} as unknown as SeatQuantityStripe
	return { client: () => client, listLineItems }
}
const product = { product: 'prod_test' }

describe('seats one team purchase bought', () => {
	it('reads the checkout line, even though the charge is refunded', async () => {
		const { client, listLineItems } = stripe(async () => ({
			data: [{ quantity: 10 }],
		}))
		await expect(
			readSeatQuantity(client, { fields: {}, orderIdentifier: 'cs_test' }),
		).resolves.toEqual({ seats: 10 })
		expect(listLineItems).toHaveBeenCalledWith('cs_test', { limit: 100 })
	})

	it('reads the invoice product line and ignores a credit line', async () => {
		const { client } = stripe(async () => ({
			data: [
				{ quantity: 4, amount: -20_000, price: product },
				{ quantity: 6, amount: 60_000, price: product },
			],
		}))
		await expect(
			readSeatQuantity(client, { fields: null, orderIdentifier: 'in_test' }),
		).resolves.toEqual({ seats: 6 })
	})

	it('uses the recorded quantity of an early-access grant without Stripe', async () => {
		await expect(
			readSeatQuantity(
				() => {
					throw new Error('no Stripe read expected')
				},
				{
					fields: { earlyAccess: true, quantity: 5 },
					orderIdentifier: 'in_test',
				},
			),
		).resolves.toEqual({ seats: 5 })
	})

	it.each([
		['two checkout lines', 'cs_x', { data: [{ quantity: 1 }, { quantity: 2 }] }],
		['a partial page', 'cs_x', { has_more: true, data: [{ quantity: 1 }] }],
		['no quantity', 'cs_x', { data: [{ quantity: null }] }],
		[
			'two invoice products',
			'in_x',
			{
				data: [
					{ quantity: 1, amount: 1, price: product },
					{ quantity: 2, amount: 1, price: product },
				],
			},
		],
		['no order reference', null, { data: [{ quantity: 1 }] }],
	])('holds on %s', async (_name, orderIdentifier, lines) => {
		const { client } = stripe(async () => lines)
		await expect(
			readSeatQuantity(client, { fields: {}, orderIdentifier }),
		).resolves.toEqual({ hold: expect.any(String) })
	})

	it('holds on a missing order but throws on an outage, so the step retries', async () => {
		const missing = stripe(async () => {
			throw Object.assign(new Error('gone'), { code: 'resource_missing' })
		})
		await expect(
			readSeatQuantity(missing.client, {
				fields: {},
				orderIdentifier: 'cs_gone',
			}),
		).resolves.toEqual({ hold: 'order_not_found' })
		const down = stripe(async () => {
			throw new Error('stripe down')
		})
		await expect(
			readSeatQuantity(down.client, { fields: {}, orderIdentifier: 'cs_x' }),
		).rejects.toThrow('stripe down')
	})
})
