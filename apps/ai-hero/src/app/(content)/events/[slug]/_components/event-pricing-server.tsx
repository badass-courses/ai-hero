import * as React from 'react'
import { headers } from 'next/headers'
import { courseBuilderAdapter, db } from '@/db'
import { products } from '@/db/schema'
import { couponTryRefused } from '@/lib/coupon-tries'
import { getPurchaseCount, remainingFromPurchaseCount } from '@/lib/purchase-count'
import { getEvent } from '@/lib/events-query'
import { visibleToViewer } from '@/lib/viewer-visibility'
import { ownsProductForBuyBox } from '@/lib/owns-product-for-buy-box'
import { isProductForSale } from '@/lib/product-availability'
import { toClientPricingProps } from '@/lib/cohort-client-shape'
import { resolvePricingLoaderCoupon } from '@/lib/pricing-decisions'
import { getPricingData } from '@/lib/pricing-query'
import { getServerAuthSession } from '@/server/auth'
import { eq } from 'drizzle-orm'

import { propsForCommerce } from '@/lib/coupon-display'
import {
	productSchema,
	type Product,
	type Purchase,
} from '@coursebuilder/core/schemas'
import { first } from '@coursebuilder/nodash'

import { toEventDisplayProps, type EventPageProps } from './event-page-props'

/**
 * Server component that fetches event pricing data and provides it via render props.
 * This enables conditional rendering and MDX compilation with pricing-aware components.
 *
 * @param props - Component configuration.
 * @param props.searchParams - URL search parameters for commerce handling.
 * @param props.eventSlug - The event slug to fetch pricing for.
 * @param props.children - Render prop function receiving EventPageProps.
 */
export async function EventPricing({
	searchParams,
	eventSlug,
	children,
}: {
	searchParams: { [key: string]: string | string[] | undefined }
	eventSlug: string
	children: (props: Omit<EventPageProps, 'purchases'>) => React.ReactNode
}) {
	const { session, ability } = await getServerAuthSession()
	const user = session?.user

	const event = await visibleToViewer(await getEvent(eventSlug))

	if (!event) {
		return null
	}

	const productParsed = productSchema.safeParse(
		first(event.resourceProducts)?.product,
	)

	let eventProps: EventPageProps
	let product: Product | null = null

	if (productParsed.success) {
		product = productParsed.data

		const countryCode =
			(await headers()).get('x-vercel-ip-country') ||
			process.env.DEFAULT_COUNTRY ||
			'US'

		const commerceProps = await propsForCommerce(
			{
				query: {
					allowPurchase: 'true',
					...searchParams,
				},
				userId: user?.id,
				products: [productParsed.data],
				countryCode,
			},
			courseBuilderAdapter,
		)

		const { merchantCouponId, usedCouponId } = await resolvePricingLoaderCoupon({
			couponIdFromCoupon: commerceProps.couponIdFromCoupon,
			couponFromCode: commerceProps.couponFromCode,
			lookupCouponById: async (couponId) =>
				(await couponTryRefused(couponId))
					? null
					: courseBuilderAdapter.couponForIdOrCode({ couponId }),
		})
		const pricingDataLoader = getPricingData({
			productId: product.id,
			merchantCouponId,
			usedCouponId,
		})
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

		const baseProps: EventPageProps = {
			event: toEventDisplayProps(event),
			availableBonuses: [],
			purchaseCount,
			quantityAvailable,
			totalQuantity: productWithQuantityAvailable?.quantityAvailable || 0,
			product,
			pricingDataLoader,
			userData: user ? { name: user.name, email: user.email! } : undefined,
			...commerceProps,
		}

		if (!user) {
			eventProps = baseProps
		} else {
			// parse only when the viewer has purchases, as before
			const productId = commerceProps.purchases?.length
				? productSchema.parse(product).id
				: undefined
			const purchaseForProduct = commerceProps.purchases?.find(
				(purchase: Purchase) => {
					return purchase.productId === productId
				},
			)

			if (!purchaseForProduct) {
				eventProps = baseProps
			} else {
				const { existingPurchase } =
					await courseBuilderAdapter.getPurchaseDetails(
						purchaseForProduct.id,
						user.id,
					)
				eventProps = {
					...baseProps,
					hasPurchasedCurrentProduct: ownsProductForBuyBox(
						commerceProps.purchases,
						productId,
					),
					existingPurchase,
				}
			}
		}
	} else {
		eventProps = {
			event: toEventDisplayProps(event),
			availableBonuses: [],
			quantityAvailable: -1,
			totalQuantity: -1,
			purchaseCount: 0,
			pricingDataLoader: Promise.resolve({
				formattedPrice: null,
				purchaseToUpgrade: null,
				quantityAvailable: -1,
			}),
		}
	}

	const ALLOW_PURCHASE = Boolean(product && isProductForSale(product))

	const clientProps = toClientPricingProps({
		...eventProps,
		allowPurchase: ALLOW_PURCHASE,
	})
	return <>{children(clientProps)}</>
}
