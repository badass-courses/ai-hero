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
