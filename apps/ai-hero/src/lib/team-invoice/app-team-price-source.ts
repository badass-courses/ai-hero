import { formatPricesForProduct } from '@coursebuilder/commerce'

import { appBulkPriceSource } from './team-price-source'

type PricingAdapter = Parameters<typeof formatPricesForProduct>[0]['ctx']

export function appTeamPriceSource(adapter: PricingAdapter) {
	return appBulkPriceSource({
		formatPrice: (request, sale) =>
			formatPricesForProduct({
				productId: request.productId,
				quantity: request.quantity,
				userId: request.userId,
				...(sale && {
					merchantCouponId: sale.merchantCouponId,
					usedCouponId: sale.couponId,
				}),
				autoApplyPPP: false,
				ctx: adapter,
			}),
		stripeCouponIdFor: async (id) =>
			(await adapter.getMerchantCoupon(id))?.identifier ?? null,
		defaultSaleCoupon: async (productId) => {
			const result = await adapter.getDefaultCoupon([productId])
			const coupon = result?.defaultMerchantCoupon
			if (!result || !coupon?.identifier) return null
			return {
				merchantCouponId: coupon.id,
				couponId: result.defaultCoupon.id,
				expires: result.defaultCoupon.expires,
				stripeCouponId: coupon.identifier,
				percentageDiscount: coupon.percentageDiscount
					? Number(coupon.percentageDiscount)
					: null,
				amountDiscount: coupon.amountDiscount ?? null,
			}
		},
	})
}
