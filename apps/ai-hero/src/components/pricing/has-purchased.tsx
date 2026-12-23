import 'server-only'

import { getActiveProductSlugMap } from '@/lib/product-slug-map'

import type { Purchase } from '@coursebuilder/core/schemas'

export type ViewerPurchase = Pick<Purchase, 'productId' | 'status' | 'totalAmount'>

// Bind this request's server-side commerce read, never MDX-supplied purchase
// facts. Unlike buy-box ownership, this offer requires a paid, non-PPP sale.
export async function createHasPurchased(purchases: readonly ViewerPurchase[] = []) {
	const paid = new Set(
		purchases
			.filter((purchase) => purchase.status === 'Valid' && purchase.totalAmount > 0)
			.map((purchase) => purchase.productId),
	)
	const bySlug = paid.size ? await getActiveProductSlugMap() : null

	return function HasPurchased({
		productId,
		productSlug,
		children,
	}: {
		productId?: string
		productSlug?: string
		children: React.ReactNode
	}) {
		const id = productId || (productSlug && bySlug?.get(productSlug))
		return id && paid.has(id) ? <>{children}</> : null
	}
}
