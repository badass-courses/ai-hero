import * as React from 'react'
import { PreviewDeploymentContext } from '@/components/preview-deployment-context'
import { couponSchema } from '@coursebuilder/core/schemas'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Every AI Hero surface that shows the C5 price, rendered with the pricing
// context a non-purchasable decision produces. The stock buy button submits
// the checkout form; on these surfaces it must never render.
const mocks = vi.hoisted(() => ({
	pricing: {} as Record<string, unknown>,
	mdxComponents: {} as Record<string, (props: any) => React.ReactNode>,
}))

vi.mock('@coursebuilder/commerce-next/pricing/pricing', () => {
	const passthrough = ({ children }: { children?: React.ReactNode }) => (
		<>{children}</>
	)
	return {
		usePricing: () => mocks.pricing,
		// The stock button: disabled only on pending, error or sold out.
		BuyButton: ({ children }: { children?: React.ReactNode }) => (
			<button type="submit" data-stock="">
				{children ?? 'Buy Now'}
			</button>
		),
		Root: passthrough,
		Product: passthrough,
		Details: passthrough,
		Purchased: ({ children }: { children?: React.ReactNode }) =>
			mocks.pricing.isPreviouslyPurchased === false ? null : <>{children}</>,
		BuyMoreSeats: passthrough,
		PPPToggle: passthrough,
		GuaranteeBadge: passthrough,
		Price: passthrough,
		Name: () => null,
		LiveQuantity: () => null,
		ProductImage: () => null,
		TeamToggle: () => null,
		TeamQuantityInput: () => null,
		LiveRefundPolicy: () => null,
		SaleCountdown: () => null,
		BuyMoreSeatsToggle: () => null,
	}
})
vi.mock('@coursebuilder/commerce-next/pricing/pricing-context', () => ({
	usePricing: () => mocks.pricing,
}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing-check-context', () => ({
	PriceCheckProvider: ({ children }: { children?: React.ReactNode }) => (
		<>{children}</>
	),
	usePriceCheck: () => ({ isDiscount: () => false, isDowngrade: () => false }),
}))
vi.mock('@coursebuilder/commerce-next/coupons/use-coupon', () => ({
	useCoupon: () => ({ validCoupon: false }),
}))
vi.mock('@coursebuilder/ui', () => ({
	Button: ({ children, asChild: _asChild, ...props }: any) => (
		<button {...props}>{children}</button>
	),
	Checkbox: () => null,
}))
vi.mock('@/trpc/react', () => ({
	api: {
		convertkit: {
			answerCheckoutSurvey: { useMutation: () => ({ mutateAsync: vi.fn() }) },
			checkoutSurveyAnswer: { useQuery: () => ({ data: undefined }) },
		},
	},
}))
vi.mock('next/navigation', () => ({
	usePathname: () => '/c5',
	useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/env.mjs', () => ({
	env: {
		NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.test',
		NEXT_PUBLIC_URL: 'https://app.test',
	},
}))
vi.mock('@/db', () => ({
	db: { query: { products: { findMany: async () => [] } } },
}))
vi.mock('@/utils/compile-mdx', () => ({
	compileMDX: async (_: string, components: typeof mocks.mdxComponents) => {
		mocks.mdxComponents = components
		return { content: null }
	},
}))

import { EventBodyWithPricing } from '@/app/(content)/events/[slug]/_components/event-body-with-pricing'
import { BuyButtonComponent } from '@/app/(content)/workshops/_components/inline-mdx-pricing'
import { PricingWidget as WorkshopPricingWidget } from '@/app/(content)/workshops/_components/pricing-widget'

import { CheckoutSurveyBuyButton } from './checkout-survey-buy-button'
import { PricingWidget as HomePricingWidget } from './home-pricing-widget'

const product = {
	id: 'product-s00zs',
	name: 'Synthetic cohort',
	type: 'cohort',
	status: 1,
	fields: { slug: 'synthetic-cohort', state: 'published' },
	resources: [
		{ resource: { type: 'cohort', fields: { slug: 'synthetic-cohort' } } },
	],
} as any
const loader = Promise.resolve({ formattedPrice: null, quantityAvailable: -1 })

it.each([
	['/events/live', '/events/live'],
	[undefined, '/products/synthetic-cohort'],
])(
	'links a purchased card to the server href or the product slug (%s)',
	(purchasedHref, expected) => {
		mocks.pricing = {
			...decisionWith('priced'),
			product,
			isPreviouslyPurchased: true,
		}
		const html = renderToStaticMarkup(
			<HomePricingWidget
				product={{ ...product, resources: [] }}
				purchasedHref={purchasedHref}
				quantityAvailable={-1}
				pricingDataLoader={loader}
				commerceProps={{}}
			/>,
		)
		expect(html).toContain(`href="${expected}"`)
	},
)

it('shows a spent-code notice in the home buy box for a non-owner', () => {
	const course = { ...product, id: 'product-ma254', type: 'self-paced' }
	mocks.pricing = {
		...decisionWith('priced'),
		product: course,
		isPreviouslyPurchased: false,
		formattedPrice: { calculatedPrice: 299, availableCoupons: [] },
	}
	const couponFromCode = {
		...couponSchema.parse({
			id: 'synthetic-spent',
			createdAt: null,
			expires: null,
			percentageDiscount: 0,
			maxUses: 1,
			usedCount: 1,
		}),
		isValid: false,
		isRedeemable: false,
		paidCouponUsedUp: true,
	}
	const html = renderToStaticMarkup(
		<HomePricingWidget
			product={course}
			quantityAvailable={-1}
			pricingDataLoader={loader}
			commerceProps={{ couponFromCode }}
		/>,
	)
	expect(html).toContain('This code has been used.')
	expect(html).not.toContain('Buy Additional Seats')
})

const authoritative = (kind: string, reasons: string[] = []) => ({
	kind,
	purchasable: kind === 'priced',
	isUpperBound: kind === 'bounded',
	amountCents: kind === 'priced' || kind === 'bounded' ? 80_000 : 0,
	unitAmountCents: 80_000,
	restriction: 'none',
	reasons,
	decisionRef: 'c5d1.0000000000000000.-',
	engineVersion: 'synthetic',
	policyVersion: 'synthetic',
})
const decisionWith = (kind: string, reasons: string[] = []) => ({
	status: 'success',
	product,
	quantity: 1,
	isSoldOut: false,
	pricingData: { quantityAvailable: -1 },
	formattedPrice: {
		fullPrice: 1000,
		calculatedPrice: 800,
		availableCoupons: [],
		authoritative: authoritative(kind, reasons),
	},
	options: {},
})

async function eventEnroll(couponIdFromCoupon?: string) {
	await EventBodyWithPricing({
		rawBody: '<Enroll />',
		viewerPurchases: [],
		pricingProps: {
			event: { id: 'event-1', fields: { slug: 'event' } },
			couponIdFromCoupon,
			product,
			hasPurchasedCurrentProduct: false,
			pricingDataLoader: loader,
			allowPurchase: true,
			userId: 'user-1',
			country: 'US',
			isSoldOut: false,
		} as any,
	})
	return mocks.mdxComponents.Enroll!({})
}

it('keeps the resolved code on the inline event buy button for price refreshes', async () => {
	const enroll = await eventEnroll('late-coupon')
	expect(enroll).toMatchObject({ props: { couponId: 'late-coupon' } })
})

const SURFACES: readonly [
	string,
	() => Promise<React.ReactNode> | React.ReactNode,
][] = [
	[
		'the workshop and cohort pricing widget',
		() => (
			<WorkshopPricingWidget
				product={product}
				quantityAvailable={-1}
				commerceProps={{ country: 'US' } as any}
				pricingDataLoader={loader as any}
				hideFeatures
			/>
		),
	],
	[
		'the cohort sidebar, with its checkout survey button',
		() => (
			<WorkshopPricingWidget
				product={product}
				quantityAvailable={-1}
				commerceProps={{ country: 'US' } as any}
				pricingDataLoader={loader as any}
				hideFeatures
				buyButton={<CheckoutSurveyBuyButton>Enroll</CheckoutSurveyBuyButton>}
			/>
		),
	],
	['the checkout survey button', () => <CheckoutSurveyBuyButton />],
	[
		'inline MDX pricing',
		() => (
			<BuyButtonComponent
				hasPurchasedCurrentProduct={false}
				product={product}
				quantityAvailable={-1}
				commerceProps={{} as any}
				pricingDataLoader={loader as any}
				resourceType="cohort"
			/>
		),
	],
	['the event body <Enroll>', eventEnroll],
	[
		'the home team card',
		() => (
			<HomePricingWidget
				product={product}
				quantityAvailable={-1}
				commerceProps={{ country: 'US' } as any}
				pricingDataLoader={loader as any}
			/>
		),
	],
]

it.each(
	SURFACES.filter(([name]) =>
		['the workshop and cohort pricing widget', 'the home team card'].includes(
			name,
		),
	),
)('says under the price that an unused credit stays (%s)', async (_, surface) => {
	const price = {
		...decisionWith('priced').formattedPrice,
		authoritative: undefined,
	}
	mocks.pricing = {
		...decisionWith('priced'),
		isPreviouslyPurchased: false,
		formattedPrice: {
			...price,
			unusedCredit: {
				amount: 100,
				discountType: 'fixed',
				reason: 'lower-without',
			},
		},
	}
	const words = 'The credit stays on your account.'
	expect((await render(surface)).split(words)).toHaveLength(2)
	mocks.pricing = { ...mocks.pricing, formattedPrice: price }
	expect(await render(surface)).not.toContain('credit')
})

const render = async (
	surface: () => Promise<React.ReactNode> | React.ReactNode,
) => renderToStaticMarkup(<>{await surface()}</>)

async function surfaceInPreview(surface: () => Promise<React.ReactNode> | React.ReactNode) {
	return <PreviewDeploymentContext.Provider value>{await surface()}</PreviewDeploymentContext.Provider>
}

describe('Buy Now on every C5 pricing surface', () => {
	beforeEach(() => {
		mocks.pricing = decisionWith('priced')
	})

	describe.each(SURFACES)('%s', (_, surface) => {
		it('hides checkout on preview even for a chargeable decision', async () => {
			const html = await render(() => surfaceInPreview(surface))
			expect(html).not.toContain('type="submit"')
		})

		it('offers checkout for a chargeable decision', async () => {
			const html = await render(surface)
			expect(html).not.toContain('data-purchase-gate')
			expect(html).not.toMatch(
				/<button[^>]*disabled=""[^>]*>[^<]*(Not open|Enrollment closed|Price unavailable)/,
			)
		})

		it.each([
			['bounded', 'Price unavailable', ['quotes-unavailable']],
			['not-open', 'Not open yet', []],
			['closed', 'Enrollment closed', []],
			['held', 'Price unavailable', ['facts-unavailable']],
		])('disables it for a %s decision', async (kind, label, reasons) => {
			mocks.pricing = decisionWith(kind, reasons)
			const html = await render(surface)
			expect(html).not.toContain('type="submit"')
			expect(html).toContain(label)
			expect(html).toMatch(/<button[^>]*disabled=""/)
		})

		it('sends a regional ticket holder to support', async () => {
			mocks.pricing = decisionWith('held', ['restricted-holder'])
			const html = await render(surface)
			expect(html).not.toContain('type="submit"')
			expect(html).toContain('data-purchase-gate="support"')
		})
	})
})
