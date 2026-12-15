import { createMongoAbility } from '@casl/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	findMany: vi.fn(async () => []),
	getServerAuthSession: vi.fn(),
	update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn() })) })),
	transaction: vi.fn(),
}))

vi.mock('@/db', () => ({
	db: {
		query: { contentResourceProduct: { findMany: mocks.findMany } },
		update: mocks.update,
		transaction: mocks.transaction,
	},
}))
vi.mock('@/lib/product-cache', () => ({ revalidateProducts: vi.fn() }))
vi.mock('@/lib/product-resource-attachment', () => ({
	attachProductResource: vi.fn(),
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))

import {
	listProductResources,
	removeResourceFromProduct,
	reorderProductResources,
} from './product-resources-query'

const attachment = { productId: 'test-product', resourceId: 'test-resource' }
const actions = [
	{
		name: 'list',
		run: () => listProductResources(attachment.productId),
		boundary: mocks.findMany,
		expected: [],
	},
	{
		name: 'remove',
		run: () => removeResourceFromProduct(attachment),
		boundary: mocks.update,
		expected: undefined,
	},
	{
		name: 'reorder',
		run: () => reorderProductResources({
			productId: attachment.productId,
			updates: [{ resourceId: attachment.resourceId, position: 0 }],
		}),
		boundary: mocks.transaction,
		expected: undefined,
	},
]

describe('product resource authorization', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.transaction.mockImplementation(async (run) =>
			run({ update: mocks.update }),
		)
	})

	it.each(actions)('denies $name to a contributor', async ({ run, boundary }) => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'contributor' } },
			ability: createMongoAbility([{ action: 'create', subject: 'Content' }]),
		})

		await expect(run()).rejects.toThrow('Unauthorized')
		expect(boundary).not.toHaveBeenCalled()
	})

	it.each(actions)('allows $name for an admin', async ({ run, boundary, expected }) => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'admin' } },
			ability: createMongoAbility([{ action: 'manage', subject: 'all' }]),
		})

		await expect(run()).resolves.toEqual(expected)
		expect(boundary).toHaveBeenCalledOnce()
	})
})
