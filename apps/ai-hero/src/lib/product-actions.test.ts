import { createMongoAbility } from '@casl/ability'
import { productSchema } from '@coursebuilder/core/schemas'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getServerAuthSession: vi.fn(),
	updateProduct: vi.fn(),
	archiveProduct: vi.fn(),
	attachProductResource: vi.fn(),
	revalidateProducts: vi.fn(),
}))

vi.mock('@/db', () => ({
	db: {},
	courseBuilderAdapter: {
		updateProduct: mocks.updateProduct,
		archiveProduct: mocks.archiveProduct,
	},
}))
vi.mock('@/db/schema', () => ({}))
vi.mock('@/coursebuilder/stripe-provider', () => ({ stripeProvider: {} }))
vi.mock('@/lib/product-cache', () => ({
	revalidateProducts: mocks.revalidateProducts,
}))
vi.mock('@/lib/product-resource-attachment', () => ({
	attachProductResource: mocks.attachProductResource,
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('@/server/logger', () => ({ log: {} }))

import { addResourceToProductById } from './product-resources-query'
import { archiveProduct, updateProduct } from './products-query'

const product = productSchema.parse({
	id: 'product-test',
	name: 'Test Product',
	createdAt: null,
	fields: { slug: 'test-product' },
})
const attachment = { productId: product.id, resourceId: 'resource-test' }
const position = { position: 2 }
const session = { user: { id: 'caller-test' } }
const admin = createMongoAbility([{ action: 'manage', subject: 'all' }])
const contributor = createMongoAbility([
	{ action: 'create', subject: 'Content' },
])

beforeEach(() => {
	vi.clearAllMocks()
	mocks.updateProduct.mockResolvedValue(product)
	mocks.archiveProduct.mockResolvedValue(product)
	mocks.attachProductResource.mockResolvedValue(position)
})

describe.each([
	{
		name: 'updateProduct',
		run: () => updateProduct(product),
		write: mocks.updateProduct,
		input: product,
		result: product,
	},
	{
		name: 'archiveProduct',
		run: () => archiveProduct(product.id),
		write: mocks.archiveProduct,
		input: product.id,
		result: product,
	},
	{
		name: 'addResourceToProductById',
		run: () => addResourceToProductById(attachment),
		write: mocks.attachProductResource,
		input: { ...attachment, addedBy: session.user.id },
		result: position,
	},
])('$name', ({ run, write, input, result }) => {
	it.each([
		{ label: 'anonymous caller', session: null, ability: admin },
		{ label: 'contributor with create Content', session, ability: contributor },
	])('refuses a $label before writing', async (auth) => {
		mocks.getServerAuthSession.mockResolvedValue(auth)
		await expect(run()).rejects.toThrow('Unauthorized')
		expect(write).not.toHaveBeenCalled()
		expect(mocks.revalidateProducts).not.toHaveBeenCalled()
	})

	it('lets an admin write', async () => {
		mocks.getServerAuthSession.mockResolvedValue({ session, ability: admin })
		await expect(run()).resolves.toEqual(result)
		expect(write).toHaveBeenCalledOnce()
		expect(write).toHaveBeenCalledWith(input)
	})
})
