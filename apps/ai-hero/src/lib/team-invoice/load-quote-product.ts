import type { TeamQuoteProduct } from './team-quote'
import { resolveMerchantIds, type MerchantIdsAdapter } from './merchant-ids'

type Catalog = Omit<MerchantIdsAdapter, 'getPriceForProduct'> & {
	getProduct: (productId: string) => Promise<TeamQuoteProduct['product'] | null>
	getPriceForProduct: (
		productId: string,
	) => Promise<{ id: string; unitAmount: number | string; status: number } | null>
}

/** Public price estimates read only the app catalog, never Stripe or buyer history. */
export async function loadTeamQuoteProduct(
	adapter: Catalog,
	productId: string,
): Promise<TeamQuoteProduct | null> {
	const [product, price] = await Promise.all([
		adapter.getProduct(productId),
		adapter.getPriceForProduct(productId),
	])
	// Limited products need open-invoice inventory from Stripe. The public quote
	// surface does not consult Stripe and only offers unlimited Crash Course seats.
	if (!product || (product.quantityAvailable ?? -1) >= 0 || price?.status !== 1)
		return null
	if (!/^\d+(?:\.\d{1,2})?$/.test(String(price.unitAmount))) return null
	const listUnitAmount = Math.round(Number(price.unitAmount) * 100)
	if (!Number.isSafeInteger(listUnitAmount) || listUnitAmount <= 0) return null
	const merchant = await resolveMerchantIds(
		{ ...adapter, getPriceForProduct: async () => price },
		productId,
	)
	return merchant
		? { product, listUnitAmount, purchaseCount: 0, heldSeats: 0 }
		: null
}
