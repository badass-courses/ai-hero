import { Suspense } from 'react'
import type { Metadata } from 'next'
import { WorkshopsIndexList } from '@/app/(content)/workshops/_components/workshops-index-list'
import {
	WorkshopsIndexPricing,
	WorkshopsIndexPricingFallback,
} from '@/app/(content)/workshops/_components/workshops-index-pricing'
import LayoutClient from '@/components/layout-client'
import config from '@/config'
import { db } from '@/db'
import { contentResourceProduct, contentResourceResource } from '@/db/schema'
import { env } from '@/env.mjs'
import { getPublicPricingProps } from '@/lib/pricing-query'
import { toWorkshopIndexItem } from '@/lib/workshops'
import { getCachedPublicWorkshops } from '@/lib/workshops-query'
import { asc } from 'drizzle-orm'

import { uniqBy } from '@coursebuilder/nodash'

export const revalidate = 3600
export const dynamic = 'force-static'

export const metadata: Metadata = {
	title: `AI Hero Workshops by ${config.author}`,
	openGraph: {
		images: [
			{
				url: `${env.NEXT_PUBLIC_URL}/api/og?title=${encodeURIComponent(`AI Hero Workshops by ${config.author}`)}`,
			},
		],
	},
}

export default async function Workshops() {
	const [products, publicWorkshops, pricing] = await Promise.all([
		db.query.contentResourceProduct.findMany({
			with: {
				resource: {
					with: {
						resources: {
							with: { resource: true },
							orderBy: asc(contentResourceResource.position),
						},
					},
				},
				product: true,
			},
			orderBy: asc(contentResourceProduct.position),
		}),
		getCachedPublicWorkshops(),
		getPublicPricingProps(),
	])
	const pricingDataLoader = pricing
		? Promise.resolve(pricing.pricingData)
		: null
	const cohortWorkshops = products.flatMap((product) =>
		product.resource.resources
			// Cohort workshops can be unlisted.
			.filter(({ resource }) => resource.type === 'workshop')
			.map((resource) => resource.resource),
	)
	// Project both sources after the cache read, even if it returns a full tree.
	const workshops = uniqBy(
		[...publicWorkshops, ...cohortWorkshops].filter(
			(workshop) => workshop.fields?.state === 'published',
		),
		(item) => item.id,
	).map(toWorkshopIndexItem)

	return (
		<LayoutClient withContainer>
			<main className="container min-h-[calc(100vh-var(--nav-height))] px-0">
				<div className="max-w-(--breakpoint-lg) mx-auto flex h-full w-full flex-col items-center">
					<div className="w-full px-5 pb-16 pt-24">
						<h1 className="font-heading text-center text-xl font-medium sm:text-3xl">
							Professional AI Workshops
						</h1>
					</div>
					<div className="relative w-full">
						<WorkshopsIndexList initialWorkshops={workshops} />
						{pricing && pricingDataLoader && (
							<Suspense
								fallback={
									<WorkshopsIndexPricingFallback
										purchasedHref={pricing.purchasedHref}
										product={pricing.product}
										initialCommerceProps={pricing.commerceProps}
										pricingDataLoader={pricingDataLoader}
										quantityAvailable={pricing.pricingData.quantityAvailable}
										initialAllowPurchase={pricing.allowPurchase}
									/>
								}
							>
								<WorkshopsIndexPricing
									purchasedHref={pricing.purchasedHref}
									product={pricing.product}
									initialCommerceProps={pricing.commerceProps}
									pricingDataLoader={pricingDataLoader}
									quantityAvailable={pricing.pricingData.quantityAvailable}
									initialAllowPurchase={pricing.allowPurchase}
								/>
							</Suspense>
						)}
					</div>
				</div>
			</main>
		</LayoutClient>
	)
}
