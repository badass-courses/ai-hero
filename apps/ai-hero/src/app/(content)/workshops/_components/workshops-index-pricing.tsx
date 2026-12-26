'use client'

import { useSearchParams } from 'next/navigation'
import { PricingWidget } from '@/components/commerce/home-pricing-widget'
import { api } from '@/trpc/react'
import { useSession } from 'next-auth/react'

import type { ClientProduct } from '@/lib/cohort-client-shape'
import type { CommerceProps, PricingData } from '@coursebuilder/commerce/types'

import { readCommerceUrlParams } from './commerce-url-params'

type WorkshopsIndexPricingProps = {
	purchasedHref?: string
	product: ClientProduct
	initialCommerceProps: CommerceProps
	/** Made once, on the server. A promise made in render is new every time, and React can't wait for it. */
	pricingDataLoader: Promise<PricingData>
	quantityAvailable: number
	initialAllowPurchase?: boolean
}

export function WorkshopsIndexPricing({
	purchasedHref,
	product,
	initialCommerceProps,
	pricingDataLoader,
	quantityAvailable,
	initialAllowPurchase = true,
}: WorkshopsIndexPricingProps) {
	const searchParams = useSearchParams()
	const {
		params: commerceUrlParams,
		hasCommerceParams,
		forceAllowPurchase,
	} = readCommerceUrlParams(searchParams)
	const { status: sessionStatus } = useSession()
	const { data: personalizedCommerceProps, isError } =
		api.pricing.propsForCommerce.useQuery(
			{ ...commerceUrlParams, productId: product.id },
			{
				enabled: sessionStatus === 'authenticated' || hasCommerceParams,
				staleTime: 60_000,
				refetchOnWindowFocus: false,
				retry: 1,
			},
		)
	const commerceProps = personalizedCommerceProps ?? initialCommerceProps

	if (!initialAllowPurchase && !forceAllowPurchase) return null
	// As on the course page: no full price while a coupon in the address is checked.
	if (
		(commerceUrlParams.code || commerceUrlParams.coupon) &&
		!personalizedCommerceProps
	) {
		return (
			<p role="status" className="px-[18px] py-12 text-center sm:px-11">
				{isError
					? 'Could not check this coupon. Reload to try again.'
					: 'Checking your coupon…'}
			</p>
		)
	}
	if (sessionStatus === 'loading' || isError) return null
	if (sessionStatus === 'authenticated' && !personalizedCommerceProps) return null
	if (
		personalizedCommerceProps &&
		(typeof personalizedCommerceProps.hasPurchaseRecord !== 'boolean' ||
			typeof personalizedCommerceProps.hasPurchasedCurrentProduct !== 'boolean')
	) return null

	return (
		<WorkshopsIndexPricingView
			product={product}
			pricingDataLoader={pricingDataLoader}
			quantityAvailable={quantityAvailable}
			purchasedHref={purchasedHref}
			commerceProps={commerceProps}
			hasPurchased={personalizedCommerceProps?.hasPurchaseRecord ?? false}
			ownsProduct={personalizedCommerceProps?.hasPurchasedCurrentProduct ?? false}
		/>
	)
}

export function WorkshopsIndexPricingFallback({
	purchasedHref,
	product,
	initialCommerceProps,
	pricingDataLoader,
	quantityAvailable,
	initialAllowPurchase = true,
}: WorkshopsIndexPricingProps) {
	if (!initialAllowPurchase) return null

	return (
		<WorkshopsIndexPricingView
			product={product}
			pricingDataLoader={pricingDataLoader}
			quantityAvailable={quantityAvailable}
			purchasedHref={purchasedHref}
			commerceProps={initialCommerceProps}
			hasPurchased={false}
			ownsProduct={false}
		/>
	)
}

function WorkshopsIndexPricingView({
	purchasedHref,
	product,
	pricingDataLoader,
	quantityAvailable,
	commerceProps,
	hasPurchased,
	ownsProduct,
}: {
	hasPurchased: boolean
	ownsProduct: boolean
	purchasedHref?: string
	product: ClientProduct
	pricingDataLoader: Promise<PricingData>
	quantityAvailable: number
	commerceProps: CommerceProps
}) {
	return (
		<section id="buy" className="mt-16">
			{!hasPurchased && (
				<h2 className="mb-10 text-balance px-5 text-center text-2xl font-bold">
					Get Access Today
				</h2>
			)}
			<div className="flex items-center justify-center border-y">
				<div className="bg-background flex w-full max-w-md flex-col border-x p-8">
					{ownsProduct ? (
						<a href={purchasedHref ?? `/products/${product.fields.slug || product.id}`}>
							{product.name} · Purchased
						</a>
					) : (
						<PricingWidget
							purchasedHref={purchasedHref}
							quantityAvailable={quantityAvailable}
							pricingDataLoader={pricingDataLoader}
							commerceProps={commerceProps}
							product={product}
						/>
					)}
				</div>
			</div>
		</section>
	)
}
