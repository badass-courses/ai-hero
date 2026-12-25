import 'server-only'

import { db } from '@/db'

import type { Product } from '@coursebuilder/core/schemas'

import { isProductForSale } from './product-availability'

/**
 * The product a claim dialog names. The layout lets browsers ask for it, so it
 * answers with the fields the dialog shows, picked by name, and only for a
 * published product.
 */
export async function getClaimProduct(
	productId: unknown,
): Promise<Product | null> {
	if (typeof productId !== 'string' || !productId) return null
	const product = await db.query.products.findFirst({
		columns: { id: true, name: true, status: true, fields: true },
		where: (products, { eq }) => eq(products.id, productId),
	})
	if (!product || !isProductForSale(product)) return null
	const url: unknown = product.fields?.image?.url
	const shown = {
		id: product.id,
		name: product.name,
		fields: typeof url === 'string' ? { image: { url } } : {},
	}
	// The dialog's type asks for a whole product.
	return shown as unknown as Product
}
