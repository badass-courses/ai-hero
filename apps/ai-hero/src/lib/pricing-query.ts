import { headers } from 'next/headers'
import { unstable_cache } from 'next/cache'
import { courseBuilderAdapter } from '@/db'
import { getServerAuthSession } from '@/server/auth'
import pluralize from 'pluralize'

import { formatPricesForProduct } from '@coursebuilder/commerce'
import { propsForCommerce } from '@/lib/coupon-display'
import { productSchema, Purchase } from '@coursebuilder/core/schemas'
import {
	PricingData,
	type FormatPricesForProductOptions,
} from '@coursebuilder/commerce/types'

import {
	toClientPricingProps,
	toClientProduct,
	withoutContent,
} from './cohort-client-shape'
import { excludeC5CompsFromCapacity } from './coupon-batches/capacity'
import { PRODUCT as C5_COMP_PRODUCT } from './coupon-batches/namespace'
import { paidCouponPricingView } from './paid-coupon-pricing-view'
import { isProductForSale } from './product-availability'
import { getProducts } from './products-query'
import { getSeatsTaken, seatsLeft } from './seats-taken-query'

export async function getPricingData(
	options: Partial<FormatPricesForProductOptions>,
): Promise<PricingData> {
	if (!options.productId)
		return {
			formattedPrice: null,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		}

	const formattedPrice = await formatPricesForProduct({
		...options,
		ctx: paidCouponPricingView(courseBuilderAdapter),
	})

	const product = await courseBuilderAdapter.getProduct(options.productId)

	const purchaseToUpgrade = formattedPrice.upgradeFromPurchaseId
		? await courseBuilderAdapter.getPurchase(
				formattedPrice.upgradeFromPurchaseId,
			)
		: null

	let resolvedQuantityAvailable: number
	const dbProductQuantityAvailable = product?.quantityAvailable

	if (dbProductQuantityAvailable === -1) {
		resolvedQuantityAvailable = -1 // Product is unlimited
	} else {
		// Product has a finite quantity: subtract the seats taken (Valid and
		// Restricted purchases; a bulk purchase is its seat quantity).
		resolvedQuantityAvailable = seatsLeft(
			dbProductQuantityAvailable,
			await getSeatsTaken(options.productId),
		)
	}

	return {
		formattedPrice,
		purchaseToUpgrade,
		quantityAvailable: resolvedQuantityAvailable,
	}
}

const featuredProduct = (products: Awaited<ReturnType<typeof getProducts>>) =>
	products.find(
		(product) =>
			isProductForSale(product) && product.fields.visibility === 'public',
	)

const publicPricingPropsCache = (key: string) =>
	unstable_cache(
		async () => {
			const product = featuredProduct(await getProducts())
			if (!product) return null

			const [pricingData, commerceProps] = await Promise.all([
				getPricingData({ productId: product.id }),
				propsForCommerce(
					{
						query: {},
						userId: undefined,
						products: [product],
						countryCode: process.env.DEFAULT_COUNTRY || 'US',
					},
					courseBuilderAdapter,
				),
			])

			return {
				allowPurchase: product.fields.visibility === 'public',
				commerceProps,
				pricingData,
				product,
			}
		},
		[key],
		{ revalidate: 600, tags: ['products', 'pricing'] },
	)

const getCachedPublicPricingProps = publicPricingPropsCache(
	'public-pricing-props-v2',
)
const getCachedPublicPricingPropsWithCompCapacity = publicPricingPropsCache(
	'public-pricing-props-c5-comp-capacity-v2',
)

/** Anonymous-safe pricing state for prerendered pages. */
export async function getPublicPricingProps() {
	const props = await (excludeC5CompsFromCapacity(C5_COMP_PRODUCT)
		? getCachedPublicPricingPropsWithCompCapacity()
		: getCachedPublicPricingProps())
	if (
		!props ||
		!isProductForSale(props.product) ||
		props.product.fields.visibility !== 'public'
	) {
		return null
	}

	// The purchased card needs a link, not the resource graph. Shape after the
	// cache read so previously cached products are safe too.
	const resource = props.product.resources?.[0]?.resource
	const purchasedHref =
		resource?.type && resource.fields?.slug
			? `/${pluralize(resource.type)}/${resource.fields.slug}`
			: `/products/${props.product.fields.slug || props.product.id}`
	const product = toClientProduct(props.product)
	return withoutContent({
		...props,
		product,
		commerceProps: { ...props.commerceProps, products: [product] },
		purchasedHref,
	})
}

export async function getPricingProps({
	searchParams,
}: {
	searchParams?: { [key: string]: string | undefined }
}) {
	const token = await getServerAuthSession()
	const user = token?.session?.user
	const product = featuredProduct(await getProducts())
	const allowPurchase = Boolean(product)
	let pricingProps
	if (product) {
		const pricingDataLoader = getPricingData({
			productId: product?.id,
		})
		const countryCode =
			(await headers()).get('x-vercel-ip-country') ||
			process.env.DEFAULT_COUNTRY ||
			'US'
		const commerceProps = await propsForCommerce(
			{
				query: {
					...searchParams,
				},
				products: [product],
				userId: user?.id,
				countryCode,
			},
			courseBuilderAdapter,
		)

		const baseProps = {
			pricingDataLoader,
			allowPurchase,
			commerceProps,
			product,
			hasPurchased: false,
		}

		if (!user) {
			pricingProps = baseProps
		} else {
			const purchaseForProduct = commerceProps.purchases?.find(
				(purchase: Purchase) => {
					return purchase.productId === productSchema.parse(product).id
				},
			)
			if (!purchaseForProduct) {
				pricingProps = baseProps
			} else {
				const { purchase, existingPurchase } =
					await courseBuilderAdapter.getPurchaseDetails(
						purchaseForProduct.id,
						user.id,
					)
				const purchasedProductIds =
					commerceProps?.purchases?.map((purchase) => purchase.productId) || []
				pricingProps = {
					...baseProps,
					hasPurchased: Boolean(
						purchase &&
						(purchase.status === 'Valid' || purchase.status === 'Restricted'),
					),
					existingPurchase,
					purchasedProductIds,
				}
			}
		}
	} else {
		return {
			pricingDataLoader: null,
			allowPurchase: false,
			commerceProps: null,
			product: null,
			hasPurchased: false,
		}
	}
	return toClientPricingProps(pricingProps)
}
