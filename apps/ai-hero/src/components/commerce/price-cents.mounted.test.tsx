// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/image', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({
	usePathname: () => '/workshops/course',
	useSearchParams: () => new URLSearchParams(),
	useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: 'unauthenticated', data: null }),
}))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://www.aihero.dev' },
}))
vi.mock('@/utils/analytics', () => ({ track: vi.fn() }))
vi.mock('@/lib/cta/conversion-intent-actions', () => ({
	completeKnownConversionIntent: vi.fn(),
}))
vi.mock('@/lib/buy-path/beacons', () => ({ BuyPathPricingBeacon: () => null }))
vi.mock('@/trpc/react', () => ({
	api: {
		convertkit: {
			answerCheckoutSurvey: { useMutation: () => ({ mutateAsync: vi.fn() }) },
			checkoutSurveyAnswer: { useQuery: () => ({ data: undefined }) },
		},
	},
}))
vi.mock('@coursebuilder/commerce-next/coupons/coupon-context', async () => ({
	CouponContext: (await import('react')).createContext({}),
}))
vi.mock('@coursebuilder/commerce-next/coupons/use-coupon', () => ({
	useCoupon: () => ({
		validCoupon: false,
		redeemableCoupon: false,
		RedeemDialogForCoupon: () => null,
	}),
}))
vi.mock(
	'@/app/(content)/workshops/_components/workshop-pricing-widget-container',
	() => ({ WorkshopPricingWidgetContainer: () => null }),
)

import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'

import { CohortEnrollPrice } from '@/app/(content)/cohorts/[slug]/_components/cohort-enroll-price'
import { CohortStaticPricingInline } from '@/app/(content)/cohorts/[slug]/_components/cohort-static-client'
import { PricingWidget as CardPricingWidget } from '@/app/(content)/workshops/_components/pricing-widget'
import {
	TextBuyButton,
	TextBuySlots,
} from '@/app/(content)/workshops/_components/text-buy-slots'
import { BuyOutsideCard } from '@/app/(content)/workshops/_components/workshop-mobile-bar'
import { PricingInline } from '@/components/pricing/pricing-inline'

import { PricingWidget as ListPricingWidget } from './home-pricing-widget'

const product = {
	id: 'product-1',
	name: 'Course',
	status: 1,
	type: 'self-paced',
	quantityAvailable: -1,
	price: { unitAmount: 299 },
	fields: { slug: 'course', state: 'published', visibility: 'public' },
} as any
const commerceProps = {
	products: [product],
	hasPurchasedCurrentProduct: false,
	hasPurchaseRecord: false,
	allowPurchase: true,
} as any

let root: Root
let host: HTMLElement
beforeEach(() => {
	;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
	host = document.body.appendChild(document.createElement('div'))
	root = createRoot(host)
})
afterEach(async () => {
	await act(async () => root.unmount())
	document.body.replaceChildren()
	vi.unstubAllGlobals()
})

/** Every place that shows a price, each reading the same quote. */
async function show(fullPrice: number, calculatedPrice: number) {
	const formattedPrice = {
		id: product.id,
		quantity: 1,
		unitPrice: fullPrice,
		fullPrice,
		calculatedPrice,
		availableCoupons: [],
		appliedMerchantCoupon:
			calculatedPrice < fullPrice
				? { id: 'mc-1', type: 'special', percentageDiscount: 0.5 }
				: undefined,
	}
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json(formattedPrice)),
	)
	const pricingDataLoader = Promise.resolve({
		formattedPrice,
		purchaseToUpgrade: null,
		quantityAvailable: -1,
	}) as any
	const shared = { product, commerceProps, pricingDataLoader }
	const box = (name: string, node: React.ReactNode) => (
		<div data-box={name}>
			<React.Suspense>{node}</React.Suspense>
		</div>
	)
	await act(async () => {
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				{box(
					'card',
					<CardPricingWidget
						{...shared}
						quantityAvailable={-1}
						pricingWidgetOptions={{ withTitle: false } as any}
					/>,
				)}
				{box('list', <ListPricingWidget {...shared} quantityAvailable={-1} />)}
				{box(
					'inline',
					<TextBuySlots>
						<TextBuyButton />
						<Pricing.Root
							product={product}
							pricingDataLoader={pricingDataLoader}
							{...commerceProps}
						>
							<BuyOutsideCard productId={product.id} />
						</Pricing.Root>
					</TextBuySlots>,
				)}
				{box(
					'enroll',
					<Pricing.Root
						product={product}
						pricingDataLoader={pricingDataLoader}
						{...commerceProps}
					>
						<CohortEnrollPrice />
					</Pricing.Root>,
				)}
				{(['original', 'discounted'] as const).map((type) => (
					<React.Fragment key={type}>
						{box(
							`words-${type}`,
							<PricingInline
								type={type}
								pricingDataLoader={pricingDataLoader}
							/>,
						)}
						{box(
							`cohort-words-${type}`,
							<CohortStaticPricingInline
								type={type}
								pricingDataLoader={pricingDataLoader}
								defaultCouponExpiresIso={null}
							/>,
						)}
					</React.Fragment>
				))}
			</QueryClientProvider>,
		)
		await new Promise((resolve) => setTimeout(resolve, 20))
	})
	await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
	return (name: string) =>
		(
			host
				.querySelector(`[data-box="${name}"]`)!
				.innerHTML.replaceAll('</button>', ' ')
				.replace(/<[^>]+>/g, '')
				.match(/\$[\d,]+(\.\d+)?/g) ?? []
		).join(' ')
}

describe('a price is shown the way it is charged', () => {
	it.each([
		// A list price, half off, a regional price, an upgrade in a sale.
		[299, 299, '$299', '$299'],
		[299, 149.5, '$299', '$149.50'],
		[299, 104.65, '$299', '$104.65'],
		[194.35, 97.17, '$194.35', '$97.17'],
		[149.5, 74.75, '$149.50', '$74.75'],
		[1295, 1035.9, '$1,295', '$1,035.90'],
	])('from %s to %s', async (full, price, fullText, priceText) => {
		const prices = await show(full, price)
		const both = full === price ? priceText : `${priceText} ${fullText}`
		// The card: the price, the old price twice (once for screen readers), the button.
		expect(prices('card')).toBe(
			full === price
				? `${priceText} ${priceText}`
				: `${both} ${fullText} ${priceText}`,
		)
		// The list box always prints cents beside its price, and repeats the old
		// price for screen readers too.
		const always = priceText.includes('.') ? priceText : `${priceText}.00`
		expect(prices('list')).toBe(
			full === price ? always : `${always} ${fullText} ${fullText}`,
		)
		expect(prices('inline')).toBe(both)
		expect(prices('enroll')).toBe(both)
		for (const words of ['words', 'cohort-words']) {
			expect(prices(`${words}-original`)).toBe(fullText)
			expect(prices(`${words}-discounted`)).toBe(priceText)
		}
	})
})
