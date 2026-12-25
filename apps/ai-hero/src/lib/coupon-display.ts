import {
	getCouponForCode as coreGetCouponForCode,
	propsForCommerce as corePropsForCommerce,
} from '@coursebuilder/commerce/props-for-commerce'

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
) =>
	typeof code === 'string'
		? coreGetCouponForCode(code, products, selectorDisplay(adapter))
		: undefined

export const propsForCommerce: typeof corePropsForCommerce = (input, adapter) =>
	corePropsForCommerce(input, selectorDisplay(adapter))
