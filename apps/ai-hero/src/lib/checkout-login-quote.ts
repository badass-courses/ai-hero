import { courseBuilderAdapter } from '@/db'
import { withTrustedPricingCountry } from '@/lib/c5-pricing/trusted-country'
import { paidCouponPricingView } from '@/lib/paid-coupon-pricing-view'
import { log } from '@/server/logger'

import { formatPricesForProduct } from '@coursebuilder/commerce'

/**
 * What an order costs somebody we don't know yet, in cents, as they are sent to
 * sign in. Undefined when it can't be told, and checkout then goes on without it.
 * It ends up where the buyer can read it, so never pass a refused coupon. An upgrade is priced from the buyer's own purchase, so it has no
 * price before they sign in.
 */
export async function quoteBeforeSignIn({
	country,
	couponId,
	upgradeFromPurchaseId,
	...order
}: {
	productId: string
	quantity: number
	country: string
	couponId?: string
	usedCouponId?: string
	upgradeFromPurchaseId?: string
}): Promise<number | undefined> {
	if (upgradeFromPurchaseId) return undefined
	try {
		const { calculatedPrice } = await withTrustedPricingCountry(country, () =>
			formatPricesForProduct({
				...order,
				country,
				merchantCouponId: couponId,
				autoApplyPPP: false,
				ctx: paidCouponPricingView(courseBuilderAdapter),
			}),
		)
		const cents = Math.round(calculatedPrice * 100)
		return cents > 0 ? cents : undefined
	} catch (error) {
		await log.warn('checkout.quote_before_sign_in.failed', {
			productId: order.productId,
			error: error instanceof Error ? error.message : String(error),
		})
		return undefined
	}
}
