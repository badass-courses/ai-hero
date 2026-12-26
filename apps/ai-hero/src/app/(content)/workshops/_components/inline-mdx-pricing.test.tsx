import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { withEventPricing } from './inline-mdx-pricing'

vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://canonical.example.test' },
}))
vi.mock('@/trpc/react', () => ({ api: {} }))
vi.mock('@/components/commerce/gated-buy-button', () => ({
	GatedBuyButton: () => null,
}))
vi.mock('@/components/commerce/used-coupon-notice', () => ({
	WorkshopUsedCouponNotice: () => null,
}))
vi.mock('@/lib/buy-path/beacons', () => ({ BuyPathPricingBeacon: () => null }))
vi.mock('./regional-pricing-note', () => ({ RegionalPricingNote: () => null }))
vi.mock('@coursebuilder/commerce-next/coupons/coupon-context', () => ({
	CouponContext: React.createContext({}),
}))
vi.mock('@coursebuilder/commerce-next/coupons/use-coupon', () => ({
	useCoupon: vi.fn(),
}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing', () => ({}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing-check-context', () => ({
	PriceCheckProvider: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing-context', () => ({
	usePricing: vi.fn(),
}))

const Inline = withEventPricing(({ hasPurchasedCurrentProduct }) => (
	<span>{hasPurchasedCurrentProduct ? 'OWNED' : 'BUY'}</span>
))

const PAST = '2020-01-01T00:00:00.000Z'
const FUTURE = '2100-01-01T00:00:00.000Z'
const CLOSED = { openEnrollment: PAST, closeEnrollment: PAST }

const render = (
	fields: Record<string, string>,
	{
		pricingProps = {},
		...props
	}: { previewPurchase?: boolean; pricingProps?: object } = {},
) => {
	// The stubbed button does not read the full commerce payload.
	const fixture = {
		resourceType: 'workshop',
		resource: { fields: { slug: 'test-workshop' } },
		pricingProps: {
			products: [
				{
					id: 'product',
					type: 'self-paced',
					status: 1,
					quantityAvailable: -1,
					fields: { state: 'published', visibility: 'public', ...fields },
				},
			],
			hasPurchasedCurrentProduct: false,
			hasPurchaseRecord: false,
			...pricingProps,
		},
		...props,
	} as unknown as React.ComponentProps<typeof Inline>
	return renderToStaticMarkup(<Inline {...fixture} />)
}

describe('inline buy button enrollment window', () => {
	it.each([
		['no dates', {}],
		['an open window', { openEnrollment: PAST, closeEnrollment: FUTURE }],
	])('shows the button with %s', (_, fields) => {
		expect(render(fields)).toContain('BUY')
	})

	it.each([
		['closed', CLOSED, 'Enrollment is closed'],
		['not open yet', { openEnrollment: FUTURE }, 'Enrollment isn’t open yet'],
	])('says so instead when %s', (_, fields, text) => {
		const html = render(fields)
		expect(html).toContain(text)
		expect(html).not.toContain('BUY')
	})

	it("does not open for another product's coupon", () => {
		const couponFromCode = {
			restrictedToProductId: 'other',
			fields: { bypassSoldOut: true },
		}
		const html = render(CLOSED, { pricingProps: { couponFromCode } })
		expect(html).toContain('Enrollment is closed')
		expect(html).not.toContain('BUY')
	})

	it('keeps the preview override, a bypass coupon and the owner view', () => {
		expect(render(CLOSED, { previewPurchase: true })).toContain('BUY')
		expect(
			render(CLOSED, {
				pricingProps: { couponFromCode: { fields: { bypassSoldOut: true } } },
			}),
		).toContain('BUY')
		expect(
			render(CLOSED, { pricingProps: { hasPurchasedCurrentProduct: true } }),
		).toContain('OWNED')
	})
})
