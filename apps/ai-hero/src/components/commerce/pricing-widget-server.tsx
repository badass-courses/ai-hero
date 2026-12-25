import { ParsedUrlQuery } from 'querystring'
import { headers } from 'next/headers'
import Link from 'next/link'
import { CohortPricingWidgetContainer } from '@/app/(content)/cohorts/[slug]/_components/cohort-pricing-widget-container'
import { PricingWidget } from '@/app/(content)/workshops/_components/pricing-widget'
import { courseBuilderAdapter, db } from '@/db'
import { products } from '@/db/schema'
import { getPurchaseCount, remainingFromPurchaseCount } from '@/lib/purchase-count'
import { env } from '@/env.mjs'
import { checkoutCancelUrl } from '@/lib/checkout-cancel-url'
import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import { getCohort } from '@/lib/cohorts-query'
import { isOnCohortWaitlist } from '@/lib/cta-gating'
import { toClientCohort, toClientPricingProps } from '@/lib/cohort-client-shape'
import { getPricingData } from '@/lib/pricing-query'
import { isProductForSale } from '@/lib/product-availability'
import { getProduct } from '@/lib/product-data.server'
import { getSubscriberForGating } from '@/lib/subscriber-gate'
import { getWorkshop } from '@/lib/workshop-read.server'
import { getServerAuthSession } from '@/server/auth'
import { eq } from 'drizzle-orm'
import { CheckCircle } from 'lucide-react'

import { PriceCheckProvider } from '@coursebuilder/commerce-next/pricing/pricing-check-context'
import { propsForCommerce } from '@/lib/coupon-display'
import { Purchase } from '@coursebuilder/core/schemas'
import { cn } from '@coursebuilder/ui/utils/cn'
import { getResourcePath } from '@coursebuilder/utils/resource-paths'

export async function PricingWidgetServer({
	productId,
	searchParams,
}: {
	productId: string
	searchParams: ParsedUrlQuery
}) {
	const { session } = await getServerAuthSession()
	const user = session?.user

	const product = await getProduct(productId)
	if (!product || !isProductForSale(product)) return null
	const slug = product.resources?.[0]?.resource?.fields?.slug
	const cohort = product.type === 'cohort' ? await getCohort(slug) : null
	const resource = product.type === 'self-paced' ? await getWorkshop(slug) : cohort
	if (!resource) return null

	const gatingSubscriber =
		product.type === 'cohort' ? await getSubscriberForGating() : null
	const isOnWaitlist = isOnCohortWaitlist(gatingSubscriber, product.name)
	const knownWaitlistIdentity = Boolean(
		gatingSubscriber?.email_address || user?.email,
	)

	const pricingDataLoader = getPricingData({ productId: product?.id })
	let productProps: any

	const countryCode =
		(await headers()).get('x-vercel-ip-country') ||
		process.env.DEFAULT_COUNTRY ||
		'US'

	let commerceProps = await propsForCommerce(
		{
			query: {
				...searchParams,
				allowPurchase: 'true',
			},
			userId: user?.id,
			products: [product],
			countryCode,
		},
		courseBuilderAdapter,
	)

	const purchaseCount = await getPurchaseCount(product.id)

	const productWithQuantityAvailable = await db
		.select({ quantityAvailable: products.quantityAvailable })
		.from(products)
		.where(eq(products.id, product.id))
		.then((res) => res[0])

	let quantityAvailable = -1

	if (productWithQuantityAvailable) {
		quantityAvailable = remainingFromPurchaseCount(
			product.id,
			productWithQuantityAvailable.quantityAvailable,
			purchaseCount,
		)
	}

	const purchaseForProduct = commerceProps.purchases?.find(
		(purchase: Purchase) => {
			return purchase.productId === product.id
		},
	)

	const baseProps = {
		availableBonuses: [],
		purchaseCount,
		quantityAvailable,
		totalQuantity: productWithQuantityAvailable?.quantityAvailable || 0,
		product,
		pricingDataLoader,
		commerceProps,
	}

	productProps = baseProps

	if (user && purchaseForProduct) {
		const { purchase, existingPurchase } =
			await courseBuilderAdapter.getPurchaseDetails(
				purchaseForProduct.id,
				user.id,
			)

		productProps = {
			...baseProps,
			hasPurchasedCurrentProduct: Boolean(purchase),
			...(Boolean(existingPurchase)
				? {
						purchasedProductIds: [existingPurchase?.productId],
						existingPurchase: existingPurchase,
					}
				: {}),
		}
	}

	const purchasedProductIds = productProps.purchasedProductIds || []
	const organizationId = productProps.organizationId

	// Extract workshops from cohort for features display
	const cohortWorkshops =
		resource?.resources?.map(({ resource }: any) => ({
			title: resource.fields.title,
			slug: resource.fields.slug,
		})) || []

	const client = toClientPricingProps(productProps)

	return productProps.hasPurchasedCurrentProduct ? (
		<div className="flex w-full flex-col items-center justify-center gap-2 px-10 pt-3 text-center text-lg sm:flex-row">
			<CheckCircle className="size-4 shrink-0 text-emerald-600 dark:text-emerald-300" />{' '}
			<span>You have already purchased a ticket to this cohort.</span>{' '}
			<Link
				className="text-primary underline"
				href={getResourcePath(resource.type, resource.fields.slug, 'view')}
			>
				View →
			</Link>
		</div>
	) : (
		<PriceCheckProvider
			purchasedProductIds={purchasedProductIds}
			organizationId={organizationId}
		>
			{cohort && (
				<CohortPricingWidgetContainer
					className="**:aria-[live='polite']:text-6xl border-b-0 pt-10"
					{...client}
					{...client.commerceProps}
					workshops={cohortWorkshops}
					cohort={toClientCohort(cohort)}
					searchParams={searchParams}
					pricingWidgetOptions={{
						withTitle: true,
						withImage: true,
					}}
					isOnWaitlist={isOnWaitlist}
					knownIdentity={knownWaitlistIdentity}
				/>
			)}
			{product?.type === 'self-paced' && (
				<PricingWidget
					className={cn('px-5')}
					workshops={[
						{
							title: resource.fields.title,
							slug: resource.fields.slug,
						},
					]}
					commerceProps={{ ...client.commerceProps, products: [client.product] }}
					hasPurchasedCurrentProduct={productProps.hasPurchasedCurrentProduct}
					product={client.product}
					quantityAvailable={quantityAvailable}
					pricingDataLoader={client.pricingDataLoader}
					pricingWidgetOptions={{
						withImage: false,
						withGuaranteeBadge: true,
						isLiveEvent: false,
						isCohort: false,

						isPPPEnabled: true,
						cancelUrl: checkoutCancelUrl(env.NEXT_PUBLIC_URL, '', isPreviewDeployment()),
					}}
					{...client.commerceProps}
				/>
			)}
		</PriceCheckProvider>
	)
}
