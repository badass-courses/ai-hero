import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	personalized: undefined as any,
	queryInput: undefined as any,
	queryOptions: undefined as any,
	search: '',
	sessionStatus: 'unauthenticated',
}))

vi.mock('next/navigation', () => ({
	usePathname: () => '/workshops/workshop',
	useSearchParams: () => new URLSearchParams(mocks.search),
}))

vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: mocks.sessionStatus }),
}))

vi.mock('@/trpc/react', () => ({
	api: {
		pricing: {
			propsForCommerce: {
				useQuery: (input: unknown, options: unknown) => {
					mocks.queryInput = input
					mocks.queryOptions = options
					return { data: mocks.personalized }
				},
			},
		},
	},
}))

vi.mock('./workshop-navigation-provider', () => ({
	useWorkshopNavigation: () => null,
}))

vi.mock('@coursebuilder/commerce-next/pricing/pricing-check-context', () => ({
	PriceCheckProvider: ({ children }: any) => children,
}))

vi.mock('./inline-mdx-pricing', () => ({
	PurchasedTicketInfo: () => <div>WORKSHOP_OWNER</div>,
	InlineBuyButton: ({ pricingProps }: any) => (
		<div data-inline-coupon={pricingProps.couponIdFromCoupon ?? 'none'} />
	),
}))

vi.mock('./workshop-pricing-widget-container', () => ({
	WorkshopPricingWidgetContainer: ({ searchParams, userId, hasPurchasedCurrentProduct }: any) => (
		<div
			data-code={searchParams.code ?? 'none'}
			data-coupon={searchParams.coupon ?? 'none'}
			data-allow-purchase={searchParams.allowPurchase ?? 'none'}
			data-user={userId ?? 'anonymous'}
		>
			{hasPurchasedCurrentProduct ? 'WORKSHOP_OWNER' : 'pricing'}
		</div>
	),
}))

import {
	WorkshopInlineBuyButton,
	WorkshopPricingClient,
	WorkshopPricingFallback,
} from './workshop-pricing'

const product = {
	id: 'product-1', status: 1,
	fields: { state: 'published', visibility: 'public' },
} as any
const pricingProps = {
	hasPurchasedCurrentProduct: false,
	hasPurchaseRecord: false,
	availableBonuses: [],
	product,
	products: [product],
	quantityAvailable: -1,
	pricingDataLoader: Promise.resolve({
		formattedPrice: null,
		purchaseToUpgrade: null,
		quantityAvailable: -1,
	}),
} as any

describe('WorkshopPricingClient', () => {
	beforeEach(() => {
		mocks.personalized = undefined
		mocks.queryInput = undefined
		mocks.queryOptions = undefined
		mocks.search = ''
		mocks.sessionStatus = 'unauthenticated'
	})

	it('keeps the code-less anonymous render unchanged without a pricing query', () => {
		const markup = renderToStaticMarkup(
			<WorkshopPricingClient {...pricingProps} />,
		)
		const fallbackMarkup = renderToStaticMarkup(
			<WorkshopPricingFallback {...pricingProps} />,
		)

		expect(markup).toBe(fallbackMarkup)
		expect(markup).toContain('data-user="anonymous"')
		expect(markup).toContain('data-code="none"')
		expect(mocks.queryOptions).toMatchObject({ enabled: false })
	})

	it.each(['anonymous', 'non-owner', 'owner'])('uses the server ownership flag for %s', (viewer) => {
		if (viewer !== 'anonymous') {
			mocks.sessionStatus = 'authenticated'
			mocks.personalized = {
				hasPurchasedCurrentProduct: viewer === 'owner',
				hasPurchaseRecord: viewer === 'owner',
			}
		}
		const markup = renderToStaticMarkup(<WorkshopPricingClient {...pricingProps} />)
		expect(markup.includes('WORKSHOP_OWNER')).toBe(viewer === 'owner')
	})

	it('does not show Buy while ownership is unknown or the product is hidden', () => {
		mocks.sessionStatus = 'authenticated'
		expect(renderToStaticMarkup(<WorkshopPricingClient {...pricingProps} />)).toBe('')
		mocks.sessionStatus = 'unauthenticated'
		mocks.search = 'allowPurchase=true'
		const draft = { ...product, fields: { ...product.fields, state: 'draft' } }
		expect(renderToStaticMarkup(<WorkshopPricingClient {...pricingProps} product={draft} />)).toBe('')
	})

	it('passes URL commerce params and hydrates their result anonymously', () => {
		mocks.search = 'code=SAVE20&coupon=launch'
		mocks.personalized = {
			products: [product],
			userId: 'coupon-visitor',
			hasPurchasedCurrentProduct: false,
			hasPurchaseRecord: false,
			couponIdFromCoupon: 'launch',
		}

		const markup = renderToStaticMarkup(
			<WorkshopPricingClient {...pricingProps} />,
		)

		expect(markup).toContain('data-user="coupon-visitor"')
		expect(markup).toContain('data-coupon="launch"')
		expect(markup).toContain('data-code="SAVE20"')
		expect(mocks.queryInput).toEqual({
			code: 'SAVE20',
			coupon: 'launch',
			allowPurchase: undefined,
			productId: product.id,
		})
		expect(mocks.queryOptions).toMatchObject({ enabled: true })
	})

	it.each(['coupon=coupon-valid', 'code=SAVE20'])(
		'holds full-price CTAs until async %s pricing arrives',
		(search) => {
			mocks.search = search
			const pending = renderToStaticMarkup(
				<WorkshopPricingClient {...pricingProps} />,
			)
			expect(pending).toContain('Checking your coupon')
			expect(pending).not.toContain('data-coupon=')
			const inlineProps = { pricingProps: { products: [product] } } as any
			const inlinePending = renderToStaticMarkup(
				<WorkshopInlineBuyButton {...inlineProps} />,
			)
			expect(inlinePending).not.toContain('data-inline-coupon')

			mocks.personalized = {
				products: [product],
				couponIdFromCoupon: 'coupon-valid',
				hasPurchasedCurrentProduct: false,
				hasPurchaseRecord: false,
			}
			const ready = renderToStaticMarkup(
				<WorkshopPricingClient {...pricingProps} />,
			)
			expect(ready).toContain('data-coupon=')
			const inlineReady = renderToStaticMarkup(
				<WorkshopInlineBuyButton {...inlineProps} />,
			)
			expect(inlineReady).toContain('data-inline-coupon="coupon-valid"')
		},
	)
})
