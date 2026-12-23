import { MDXRemoteSerializeResult } from 'next-mdx-remote'

import { Coupon, Product, Purchase } from '@coursebuilder/core/schemas'
import { CommerceProps, PricingData } from '@coursebuilder/commerce/types'

export type WorkshopOwnership = {
	hasPurchasedCurrentProduct: boolean
	hasPurchaseRecord: boolean
}

export type WorkshopPageProps = WorkshopOwnership & {
	quantityAvailable: number
	product?: Product
	mdx?: MDXRemoteSerializeResult
	availableBonuses: any[]
	existingPurchase?: (Purchase & { product?: Product | null }) | null
	purchasedProductIds?: string[]
	userId?: string
	pricingDataLoader: Promise<PricingData>
	/** Active site-wide sale coupon for the product (e.g. launch intro price). */
	defaultCoupon?: Coupon | null
} & Omit<CommerceProps, 'purchases'>
