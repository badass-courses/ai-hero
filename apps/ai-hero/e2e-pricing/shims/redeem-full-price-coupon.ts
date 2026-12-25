export async function redeemFullPriceCoupon(): Promise<never> {
	throw new Error('The pricing browser fixture must not redeem a coupon')
}
