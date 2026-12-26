import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	sessionStatus: 'unauthenticated',
	personalized: undefined as any,
	search: '',
	isError: false,
	queryInput: undefined as any,
	queryOptions: undefined as any,
}))

vi.mock('next/navigation', () => ({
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
					return { data: mocks.personalized, isError: mocks.isError }
				},
			},
		},
	},
}))

vi.mock('@/components/commerce/home-pricing-widget', () => ({
	PricingWidget: ({
		commerceProps,
	}: {
		commerceProps: { userId?: string }
	}) => <div data-user={commerceProps.userId ?? 'anonymous'}>pricing</div>,
}))

import {
	WorkshopsIndexPricing,
	WorkshopsIndexPricingFallback,
} from './workshops-index-pricing'

const product = { id: 'product-1', fields: { slug: 'course' } } as any
const pricingDataLoader = Promise.resolve({
	formattedPrice: null,
	purchaseToUpgrade: null,
	quantityAvailable: -1,
} as any)
const initialCommerceProps = { products: [product] } as any

describe('WorkshopsIndexPricing', () => {
	beforeEach(() => {
		mocks.sessionStatus = 'unauthenticated'
		mocks.personalized = undefined
		mocks.search = ''
		mocks.isError = false
		mocks.queryInput = undefined
		mocks.queryOptions = undefined
	})

	it('keeps the code-less anonymous render unchanged without a pricing query', () => {
		const markup = renderToStaticMarkup(
			<WorkshopsIndexPricing
				product={product}
				pricingDataLoader={pricingDataLoader}
				quantityAvailable={-1}
				initialCommerceProps={initialCommerceProps}
			/>,
		)
		const fallbackMarkup = renderToStaticMarkup(
			<WorkshopsIndexPricingFallback
				product={product}
				pricingDataLoader={pricingDataLoader}
				quantityAvailable={-1}
				initialCommerceProps={initialCommerceProps}
			/>,
		)

		expect(markup).toBe(fallbackMarkup)
		expect(markup).toContain('data-user="anonymous"')
		expect(markup).toContain('Get Access Today')
		expect(mocks.queryOptions).toMatchObject({ enabled: false })
	})

	it('hydrates URL code commerce for an anonymous visitor', () => {
		mocks.search = 'code=SAVE20'
		mocks.personalized = {
			products: [product],
			userId: 'coupon-visitor',
			hasPurchasedCurrentProduct: false,
			hasPurchaseRecord: false,
		}

		const markup = renderToStaticMarkup(
			<WorkshopsIndexPricing
				product={product}
				pricingDataLoader={pricingDataLoader}
				quantityAvailable={-1}
				initialCommerceProps={initialCommerceProps}
			/>,
		)

		expect(markup).toContain('data-user="coupon-visitor"')
		expect(mocks.queryInput).toEqual({
			code: 'SAVE20',
			coupon: undefined,
			allowPurchase: undefined,
			productId: product.id,
		})
		expect(mocks.queryOptions).toMatchObject({ enabled: true })
	})

	it('shows no price until a coupon in the address is checked', () => {
		const show = () =>
			renderToStaticMarkup(
				<WorkshopsIndexPricing
					product={product}
					pricingDataLoader={pricingDataLoader}
					quantityAvailable={-1}
					initialCommerceProps={initialCommerceProps}
				/>,
			)
		for (const search of ['coupon=coupon-1', 'code=SAVE20']) {
			mocks.search = search
			mocks.isError = false
			expect(show()).toContain('Checking your coupon…')
			expect(show()).not.toContain('pricing')
			mocks.isError = true
			expect(show()).toContain('Could not check this coupon.')
			expect(show()).not.toContain('pricing')
		}
	})

	it('uses member commerce state after hydration', () => {
		mocks.sessionStatus = 'authenticated'
		mocks.personalized = {
			products: [product],
			userId: 'user-1',
			hasPurchaseRecord: true,
			hasPurchasedCurrentProduct: true,
		}

		const markup = renderToStaticMarkup(
			<WorkshopsIndexPricing
				product={product}
				pricingDataLoader={pricingDataLoader}
				quantityAvailable={-1}
				initialCommerceProps={initialCommerceProps}
			/>,
		)

		expect(markup).toContain('Purchased')
		expect(markup).not.toContain('pricing')
		expect(markup).not.toContain('Get Access Today')
		expect(mocks.queryOptions).toMatchObject({ enabled: true })
	})

	it('forces the pricing widget for allowPurchase URL testing', () => {
		mocks.search = 'allowPurchase=true'

		const markup = renderToStaticMarkup(
			<WorkshopsIndexPricing
				product={product}
				pricingDataLoader={pricingDataLoader}
				quantityAvailable={-1}
				initialCommerceProps={initialCommerceProps}
				initialAllowPurchase={false}
			/>,
		)

		expect(markup).toContain('data-user="anonymous"')
		expect(mocks.queryInput).toMatchObject({ allowPurchase: 'true' })
		expect(mocks.queryOptions).toMatchObject({ enabled: true })
	})
})
