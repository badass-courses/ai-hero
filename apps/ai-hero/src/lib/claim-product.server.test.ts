import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const findFirst = vi.hoisted(() => vi.fn())
vi.mock('@/db', () => ({ db: { query: { products: { findFirst } } } }))

import { getClaimProduct } from './claim-product.server'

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

beforeEach(() => {
	findFirst.mockReset()
	findFirst.mockResolvedValue(row)
})

describe('the product a claim dialog names', () => {
	it.each(['public', 'unlisted'])(
		'answers with only what the dialog shows: %s',
		async (visibility) => {
			findFirst.mockResolvedValue(withFields({ visibility }))
			expect(await getClaimProduct('product-1')).toStrictEqual({
				id: 'product-1',
				name: 'Course',
				fields: { image: { url: 'https://example.test/a.png' } },
			})
		},
	)

	it('reads nothing attached to the product', async () => {
		await getClaimProduct('product-1')
		expect(findFirst).toHaveBeenCalledOnce()
		const { where, ...query } = findFirst.mock.calls[0]![0]
		expect(query).toStrictEqual({
			columns: { id: true, name: true, status: true, fields: true },
		})
		const eq = vi.fn()
		where({ id: 'the id column' }, { eq })
		expect(eq.mock.calls).toEqual([['the id column', 'product-1']])
	})

	it.each([[undefined], [null], ['text'], [{}], [{ url: { a: 1 } }]])(
		'leaves out an image without an address: %j',
		async (image) => {
			findFirst.mockResolvedValue(withFields({ image }))
			expect(await getClaimProduct('product-1')).toStrictEqual({
				id: 'product-1',
				name: 'Course',
				fields: {},
			})
		},
	)

	it.each([
		['unknown', undefined],
		['draft', withFields({ state: 'draft' })],
		['archived', withFields({ state: 'archived' })],
		['private', withFields({ visibility: 'private' })],
		['without a visibility', withFields({ visibility: undefined })],
		['switched off', { ...row, status: 0 }],
		['without fields', { ...row, fields: null }],
	])('answers null for a product that is %s', async (_name, stored) => {
		findFirst.mockResolvedValue(stored)
		expect(await getClaimProduct('product-1')).toBeNull()
	})

	it.each([5, 0, true, null, undefined, '', [0], ['product-1'], {}])(
		'takes only text: %j',
		async (value) => {
			expect(await getClaimProduct(value)).toBeNull()
			expect(findFirst).not.toHaveBeenCalled()
		},
	)

	it('is the lookup the layout gives the browser', () => {
		const layout = readFileSync('src/app/layout.tsx', 'utf8')
		expect(layout.replace(/\s+/g, ' ')).toContain(
			"getProduct={async (productId: string) => { 'use server' return getClaimProduct(productId) }}",
		)
	})
})
