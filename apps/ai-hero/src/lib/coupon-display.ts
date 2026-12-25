import {
	getCouponForCode as coreGetCouponForCode,
	propsForCommerce as corePropsForCommerce,
} from '@coursebuilder/commerce/props-for-commerce'

import { isInactiveClaimLink } from './claim-link'
import { inRowNamespace } from './coupon-batches/namespace'
import { couponTryRefused } from './coupon-tries'
import { couponDisplayView } from './paid-coupon-pricing-view'

const selectorDisplay = <T extends Parameters<typeof coreGetCouponForCode>[2]>(
	adapter: T,
) => {
	const display = couponDisplayView(adapter)
	const read = display.getCoupon.bind(display)
	return Object.assign(display, {
		getCoupon: async (key: string) =>
			inRowNamespace(key) || (await couponTryRefused(key)) ? null : read(key),
	})
}

export type { PropsForCommerce } from '@coursebuilder/commerce/props-for-commerce'

/** The layout serves this to browsers, so the code can be anything at all. */
export const getCouponForCode: typeof coreGetCouponForCode = async (
	code: unknown,
	products,
	adapter,
) => {
	if (typeof code !== 'string') return undefined
	const coupon = await coreGetCouponForCode(
		code,
		products,
		selectorDisplay(adapter),
	)
	// The package doesn't look at the status, and a claim would be refused.
	return coupon && isInactiveClaimLink(coupon)
		? { ...coupon, isValid: false, isRedeemable: false }
		: coupon
}

export const propsForCommerce: typeof corePropsForCommerce = (input, adapter) =>
	corePropsForCommerce(input, selectorDisplay(adapter))
