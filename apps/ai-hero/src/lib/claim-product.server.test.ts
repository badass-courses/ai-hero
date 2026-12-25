import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findFirst, getCoupon } = vi.hoisted(() => ({
	findFirst: vi.fn(),
	getCoupon: vi.fn(),
}))
vi.mock('@/db', () => ({
	db: { query: { products: { findFirst } } },
	courseBuilderAdapter: { getCoupon },
}))
vi.mock('./coupon-tries', () => ({ couponTryRefused: async () => false }))

import { getClaimProduct } from './claim-product.server'

const CODE = 'synthetic-code'
const free = {
	id: CODE,
	code: null,
	createdAt: new Date('2026-10-01T00:00:00Z'),
	expires: null as Date | null,
	fields: {},
	maxUses: 5,
	usedCount: 0,
	default: false,
	merchantCouponId: null,
	status: 1,
	percentageDiscount: 1,
	restrictedToProductId: 'product-1' as string | null,
}

/** A stored product with everything a row and its attachments can hold. */
const row = {
	id: 'product-1',
	name: 'Course',
	key: 'key',
	type: 'cohort',
	status: 1,
	quantityAvailable: 7,
	createdAt: new Date(),
	fields: {
		slug: 'course',
		state: 'published',
		visibility: 'public',
		description: 'about it',
		image: { url: 'https://example.test/a.png', alt: 'alt', width: 1 },
		discordRoleId: 'role',
		body: 'body',
	} as Record<string, unknown>,
	price: { unitAmount: 100 },
	prices: [{ unitAmount: 100 }],
	resources: [
		{
			resource: { fields: { title: 'Event', body: 'attached' }, resources: [] },
		},
	],
}
const withFields = (fields: Record<string, unknown>) => ({
	...row,
	fields: { ...row.fields, ...fields },
})
const shown = {
	id: 'product-1',
	name: 'Course',
	fields: { image: { url: 'https://example.test/a.png' } },
}

beforeEach(() => {
	findFirst.mockReset().mockResolvedValue(row)
	getCoupon
		.mockReset()
		.mockImplementation(async (key: unknown) => (key === CODE ? free : null))
})

describe('the product a claim dialog names', () => {
	it.each([
		['public', row],
		['unlisted', withFields({ visibility: 'unlisted' })],
		['private', withFields({ visibility: 'private' })],
		['without a visibility', withFields({ visibility: undefined })],
		['archived', withFields({ state: 'archived' })],
		['draft', withFields({ state: 'draft' })],
		['switched off', { ...row, status: 0 }],
	])(
		'answers a working code with only what the dialog shows: %s',
		async (_state, stored) => {
			findFirst.mockResolvedValue(stored)
			expect(await getClaimProduct(CODE)).toStrictEqual(shown)
		},
	)

	it('reads nothing attached to the product', async () => {
		await getClaimProduct(CODE)
		expect(findFirst).toHaveBeenCalledOnce()
		const { where, ...query } = findFirst.mock.calls[0]![0]
		expect(query).toStrictEqual({
			columns: { id: true, name: true, fields: true },
		})
		const eq = vi.fn()
		where({ id: 'the id column' }, { eq })
		expect(eq.mock.calls).toEqual([['the id column', 'product-1']])
	})

	it.each([
		['with no fields', { ...row, fields: null }],
		['with no image', withFields({ image: undefined })],
		['with an empty image', withFields({ image: null })],
		['with text for an image', withFields({ image: 'text' })],
		['with an image and no address', withFields({ image: {} })],
		['with an odd address', withFields({ image: { url: { a: 1 } } })],
	])('leaves the image out for a product %s', async (_name, stored) => {
		findFirst.mockResolvedValue(stored)
		expect(await getClaimProduct(CODE)).toStrictEqual({ ...shown, fields: {} })
	})

	it.each([
		['switched off', { status: 0 }],
		['used up', { usedCount: 5 }],
		['expired', { expires: new Date('2026-10-02T00:00:00Z') }],
		['a discount', { percentageDiscount: 0.4 }],
		['for no product', { restrictedToProductId: null }],
	])('reads no product for a code that is %s', async (_name, change) => {
		getCoupon.mockResolvedValue({ ...free, ...change })
		expect(await getClaimProduct(CODE)).toBeNull()
		expect(findFirst).not.toHaveBeenCalled()
	})

	it('reads no product for a product id', async () => {
		expect(await getClaimProduct('product-1')).toBeNull()
		expect(findFirst).not.toHaveBeenCalled()
	})

	it('answers null when the product is gone', async () => {
		findFirst.mockResolvedValue(undefined)
		expect(await getClaimProduct(CODE)).toBeNull()
	})

	it.each([5, 0, true, null, undefined, '', [0], [CODE], {}])(
		'takes only text: %j',
		async (value) => {
			expect(await getClaimProduct(value)).toBeNull()
			expect(getCoupon).not.toHaveBeenCalled()
			expect(findFirst).not.toHaveBeenCalled()
		},
	)
})
