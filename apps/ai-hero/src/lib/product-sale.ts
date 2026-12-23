import 'server-only'

import { db } from '@/db'

type SaleProduct = {
	status: number
	fields: { state?: unknown; visibility?: unknown } | null
}

// Product deletion is fields.state = 'deleted'. Only a published product
// may be sold, including an unlisted one reached through its direct link.
export function isProductForSale({ status, fields }: SaleProduct) {
	return (
		status === 1 &&
		fields?.state === 'published' &&
		(fields.visibility === 'public' || fields.visibility === 'unlisted')
	)
}

// Read the stored fields: the adapter defaults a missing visibility to
// 'unlisted'. Never give checkout the editor preview exception.
export async function getSaleProduct(id: string) {
	const row = await db.query.products.findFirst({
		columns: { status: true, fields: true, type: true },
		where: (products, { eq }) => eq(products.id, id),
	})
	return row && isProductForSale(row) ? row : null
}
