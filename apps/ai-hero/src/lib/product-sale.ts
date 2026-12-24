import 'server-only'

import { db } from '@/db'

import { isProductForSale } from './product-availability'

// Read the stored fields: the adapter defaults a missing visibility to
// 'unlisted'. Never give checkout the editor preview exception.
export async function getSaleProduct(id: string) {
	const row = await db.query.products.findFirst({
		columns: {
			status: true,
			fields: true,
			type: true,
			quantityAvailable: true,
		},
		where: (products, { eq }) => eq(products.id, id),
	})
	return row && isProductForSale(row) ? row : null
}
