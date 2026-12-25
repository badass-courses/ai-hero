import 'server-only'

import { courseBuilderAdapter, db } from '@/db'

import type { Product } from '@coursebuilder/core/schemas'

import { getCouponForCode } from './coupon-display'

/**
 * The product a claim dialog names. The layout lets browsers ask for it, so it
 * answers with the fields the dialog shows, picked by name, and only for a
 * code that can be claimed. It doesn't look at the product's state: the claim
 * gives the place in any state, so the dialog has to open.
 */
export async function getClaimProduct(code: unknown): Promise<Product | null> {
	if (typeof code !== 'string' || !code) return null
	const coupon = await getCouponForCode(code, [], courseBuilderAdapter)
	const productId = coupon?.restrictedToProductId
	if (!productId || !coupon.isValid || !coupon.isRedeemable) return null
	const product = await db.query.products.findFirst({
		columns: { id: true, name: true, fields: true },
		where: (products, { eq }) => eq(products.id, productId),
	})
	if (!product) return null
	const url: unknown = product.fields?.image?.url
	const shown = {
		id: product.id,
		name: product.name,
		fields: typeof url === 'string' ? { image: { url } } : {},
	}
	// The dialog's type asks for a whole product.
	return shown as unknown as Product
}
