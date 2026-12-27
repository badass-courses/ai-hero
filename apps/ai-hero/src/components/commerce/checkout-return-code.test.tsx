// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { resolveCheckoutCancelUrl } from '@/lib/checkout-cancel-url'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'

const SITE = 'https://example.test'
const state = vi.hoisted(() => ({ cancelUrl: '' }))
vi.mock('@coursebuilder/commerce-next/pricing/pricing-context', () => ({
	usePricing: () => ({
		product: { id: 'course', type: 'self-paced' },
		isTeamPurchaseActive: false,
		quantity: 1,
		// A sale beat the code, so the order names the sale.
		formattedPrice: {
			id: 'course',
			quantity: 1,
			calculatedPrice: 199,
			usedCouponId: 'sale',
			appliedMerchantCoupon: { id: 'sale-merchant' },
		},
		options: { cancelUrl: state.cancelUrl },
	}),
}))

/** Opens a page, presses Buy twice, and returns the order it sends. */
async function buy(address: string, cancelUrl = `${SITE}/courses/one`) {
	state.cancelUrl = cancelUrl
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	window.location.href = `${SITE}${address}`
	const host = document.body.appendChild(document.createElement('div'))
	const root = createRoot(host)
	await act(async () =>
		root.render(
			<Pricing.Product>
				<button>Buy</button>
			</Pricing.Product>,
		),
	)
	const form = host.querySelector('form')!
	form.addEventListener('submit', (event) => event.preventDefault())
	for (let press = 0; press < 2; press++)
		await act(async () => form.querySelector('button')!.click())
	const order = new URL(form.action, SITE)
	await act(async () => root.unmount())
	host.remove()
	return order
}
const returnsTo = (order: URL) =>
	resolveCheckoutCancelUrl(SITE, order.searchParams.get('cancelUrl') ?? '')

afterEach(() => {
	vi.unstubAllGlobals()
})

it.each([
	['/courses/one?code=SAVE+30%26more', '?code=SAVE+30%26more'],
	['/courses/one?coupon=coupon_1', '?coupon=coupon_1'],
	['/courses/one?claim=coupon_1', '?claim=coupon_1'],
	['/courses/one?coupon=a&utm_source=mail&code=b#buy', '?code=b&coupon=a'],
	['/courses/one?code=&utm_source=mail', ''],
	[`/courses/one?code=${'a'.repeat(200)}`, `?code=${'a'.repeat(200)}`],
	[`/courses/one?code=${'a'.repeat(201)}&coupon=b`, '?coupon=b'],
	['/courses/one', ''],
])('a buyer on %s comes back to the page with "%s"', async (address, query) => {
	const order = await buy(address)
	expect(returnsTo(order)).toBe(`${SITE}/courses/one${query}`)
	// The order itself stays what the page shows.
	expect(order.pathname).toBe('/api/coursebuilder/checkout/stripe')
	order.searchParams.delete('cancelUrl')
	expect(Object.fromEntries(order.searchParams)).toEqual({
		productId: 'course',
		couponId: 'sale-merchant',
		bulk: 'false',
		quantity: '1',
		usedCouponId: 'sale',
		shownTotalCents: '19900',
	})
})

it('leaves an order without a return address alone', async () => {
	const order = await buy('/courses/one?code=b', '')
	expect(order.searchParams.get('cancelUrl')).toBe('')
})
