import React from 'react'
import { PreviewDeploymentContext } from '@/components/preview-deployment-context'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import { withEventPricing } from './inline-mdx-pricing'
import { WorkshopPricingWidgetContainer } from './workshop-pricing-widget-container'

vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://canonical.example.test' },
}))
vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: 'unauthenticated' }),
}))
vi.mock('@/trpc/react', () => ({ api: {} }))
vi.mock('@/utils/analytics', () => ({ track: vi.fn() }))
vi.mock('@/components/cta/conversion-intent-button', () => ({
	ConversionIntentButton: () => null,
}))
vi.mock('@/components/cta/conversion-intent-form', () => ({
	ConversionIntentForm: () => null,
}))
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
vi.mock('./pricing-widget', () => ({
	PricingWidget: ({
		pricingWidgetOptions,
	}: {
		pricingWidgetOptions: { cancelUrl: string }
	}) => <form data-cancel-url={pricingWidgetOptions.cancelUrl} />,
}))

const Inline = withEventPricing(({ pricingWidgetOptions }) => (
	<form data-cancel-url={pricingWidgetOptions?.cancelUrl} />
))

const product = {
	id: 'product',
	status: 1,
	quantityAvailable: 10,
	fields: { state: 'published', visibility: 'public' },
}
const override = 'https://canonical.example.test/caller-override'
const path = '/workshops/test-workshop'

it.each([
	{ preview: true, expected: path },
	{ preview: false, expected: override },
])(
	'resolves inline and sidebar cancel URLs with preview=$preview',
	({ preview, expected }) => {
		const inlineProps = {
			resourceType: 'workshop',
			resource: { fields: { slug: 'test-workshop' } },
			pricingProps: {
				products: [product],
				hasPurchasedCurrentProduct: false,
				hasPurchaseRecord: false,
			},
			pricingOptions: { cancelUrl: override },
		} as unknown as React.ComponentProps<typeof Inline>
		const sidebarProps = {
			product,
			hasPurchasedCurrentProduct: false,
			hasPurchaseRecord: false,
			quantityAvailable: 10,
			pathname: path,
			searchParams: { allowPurchase: 'true' },
			pricingWidgetOptions: { cancelUrl: override },
		} as unknown as React.ComponentProps<typeof WorkshopPricingWidgetContainer>

		for (const element of [
			<Inline key="inline" {...inlineProps} />,
			<WorkshopPricingWidgetContainer key="sidebar" {...sidebarProps} />,
		]) {
			const html = renderToStaticMarkup(
				<PreviewDeploymentContext.Provider value={preview}>
					{element}
				</PreviewDeploymentContext.Provider>,
			)
			expect(html).toContain(`data-cancel-url="${expected}"`)
			if (preview) expect(html).not.toContain(override)
		}
	},
)

it.each([
	['this product', 'product', true],
	['another product', 'other', false],
])(
	'a sold-out workshop with a coupon for %s',
	(_, restrictedToProductId, opens) => {
		const props = {
			product: { ...product, quantityAvailable: 0 },
			hasPurchasedCurrentProduct: false,
			hasPurchaseRecord: false,
			quantityAvailable: 0,
			pathname: path,
			couponFromCode: {
				restrictedToProductId,
				fields: { bypassSoldOut: true },
			},
		} as unknown as React.ComponentProps<typeof WorkshopPricingWidgetContainer>
		const html = renderToStaticMarkup(
			<WorkshopPricingWidgetContainer {...props} />,
		)
		expect(html.includes('data-cancel-url')).toBe(opens)
		expect(html.includes('Every seat is taken')).toBe(!opens)
	},
)
