'use client'

import React from 'react'
import { BuyPathPricingBeacon } from '@/lib/buy-path/beacons'
import { couponOpensSale, inlineBuyLabel } from '@/lib/pricing-decisions'
import Link from 'next/link'
import { GatedBuyButton } from '@/components/commerce/gated-buy-button'
import { WorkshopUsedCouponNotice } from '@/components/commerce/used-coupon-notice'
import { TYPE } from '@/components/landing/type'
import Spinner from '@/components/spinner'
import { env } from '@/env.mjs'
import { checkoutCancelUrl } from '@/lib/checkout-cancel-url'
import { productEnrollmentPhase } from '@/lib/enrollment-window'
import { PreviewDeploymentContext } from '@/components/preview-deployment-context'
import type { Cohort } from '@/lib/cohort'
import type { Event } from '@/lib/events'
import type { MinimalWorkshop, Workshop } from '@/lib/workshops'
import { api } from '@/trpc/react'
import { formatInTimeZone } from 'date-fns-tz'
import { BadgeCheck, ExternalLink } from 'lucide-react'
import { type CountdownRenderProps } from 'react-countdown'

import { CouponContext } from '@coursebuilder/commerce-next/coupons/coupon-context'
import { useCoupon } from '@coursebuilder/commerce-next/coupons/use-coupon'
import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'
import { PriceCheckProvider } from '@coursebuilder/commerce-next/pricing/pricing-check-context'
import { usePricing } from '@coursebuilder/commerce-next/pricing/pricing-context'
import { isProductForSale } from '@/lib/product-availability'
import type { WorkshopOwnership } from './workshop-page-props'
import { Product, Purchase } from '@coursebuilder/core/schemas'
import type {
	CommerceProps,
	FormattedPrice,
	PricingOptions,
} from '@coursebuilder/commerce/types'
import { formatUsd } from '@coursebuilder/commerce/format-usd'
import { cn } from '@coursebuilder/ui/utils/cn'
import { getResourcePath } from '@coursebuilder/utils/resource-paths'

import { RegionalPricingNote } from './regional-pricing-note'
import { WORKSHOP_CTA_BUTTON } from './workshop-cta-button'

export type PricingData = {
	formattedPrice?: FormattedPrice | null
	purchaseToUpgrade?: Purchase | null
	quantityAvailable: number
}

export type PricingComponentProps = {
	product: Product
	quantityAvailable: number
	commerceProps: CommerceProps
	pricingDataLoader: Promise<PricingData>
	hasPurchasedCurrentProduct: boolean
	pricingWidgetOptions?: Partial<PricingOptions>
	centered?: boolean
	resourceType: string
	className?: string
	/**
	 * When set, a slim regional-pricing strip renders alongside the buy button
	 * (anchored to the nearest positioned ancestor — the mobile bottom bar) and
	 * taps scroll to this element id. Mobile-bar only: on desktop the buy box
	 * itself carries the regional-pricing checkbox.
	 */
	regionalPricingNoteTargetId?: string
}

/**
 * Buy ticket button only
 */
export const BuyButtonComponent: React.FC<
	PricingComponentProps & { centered?: boolean; resourceType: string }
> = ({
	product,
	commerceProps,
	pricingDataLoader,
	pricingWidgetOptions,
	hasPurchasedCurrentProduct,
	centered,
	className,
	resourceType,
	regionalPricingNoteTargetId,
}) => {
	const couponFromCode = commerceProps?.couponFromCode
	const { validCoupon } = useCoupon(couponFromCode)
	const couponId =
		commerceProps?.couponIdFromCoupon ||
		(validCoupon ? couponFromCode?.id : undefined)

	return hasPurchasedCurrentProduct ? (
		<PurchasedTicketInfo centered={centered} resourceType={resourceType} />
	) : (
		<Pricing.Root
			key={`${product.id}:${couponId ?? 'regular'}`}
			className={cn('flex items-start justify-start')}
			product={product}
			couponId={couponId}
			options={pricingWidgetOptions}
			userId={commerceProps?.userId}
			pricingDataLoader={pricingDataLoader}
		>
			<BuyPathPricingBeacon productId={product.id} />
			<Pricing.Product>
				<Buy
					resourceType={resourceType}
					className={className}
					centered={centered}
				/>
				{regionalPricingNoteTargetId && (
					<RegionalPricingNote targetId={regionalPricingNoteTargetId} />
				)}
			</Pricing.Product>
			<WorkshopUsedCouponNotice
				coupon={couponFromCode}
				productId={product.id}
			/>
		</Pricing.Root>
	)
}

const Buy = ({
	centered,
	resourceType,
	className,
}: {
	centered?: boolean
	resourceType: string
	className?: string
}) => {
	const {
		formattedPrice,
		status,
		product,
		pricingData: { quantityAvailable },
		isSoldOut,
	} = usePricing()
	const fullPrice = formattedPrice?.fullPrice || 0

	const finalPrice = formattedPrice?.calculatedPrice || 0
	const savings = fullPrice - finalPrice

	// The house gold CTA with the price riding along in mono — the button and
	// the number it commits you to are one object (`Workshop Landing.dc.html`
	// § "Mobile bottom bar"). The blue fill and the animated shine are gone:
	// the site has one accent and it is not blue, and permanent motion is not
	// how a resting button earns attention (DESIGN rules 7 and 13).
	return (
		<>
			<GatedBuyButton className={cn(WORKSHOP_CTA_BUTTON, className)}>
				<span data-label="">{inlineBuyLabel({ isSoldOut })}</span>
				<span
					data-divider=""
					className="bg-accent-fill-foreground/25 mx-2.5 h-4 w-px"
				/>
				<span className="flex items-baseline font-mono text-[13px] font-medium">
					{status === 'error' ? (
						<span>Price unavailable</span>
					) : status === 'pending' ? (
						<Spinner className="size-4" />
					) : (
						<>
							<span className="tabular-nums">
								{formatUsd(finalPrice).dollars}
							</span>
							{savings > 0 && !isSoldOut && (
								<span className="ml-1.5 font-normal line-through opacity-60">
									{formatUsd(fullPrice).dollars}
								</span>
							)}
						</>
					)}
				</span>
			</GatedBuyButton>
			{status === 'error' && (
				<p role="alert" className="text-muted-foreground mt-2 text-sm">
					Price unavailable. Reload to try again.
				</p>
			)}
		</>
	)
}

/**
 * Higher-order component that provides common pricing functionality
 * and data handling, while allowing for different pricing UI variations
 */
export const withEventPricing = (
	PricingComponent: React.ComponentType<PricingComponentProps>,
) => {
	return function WithEventPricing({
		pricingProps,
		resource,
		pricingOptions,
		pricingDataLoader,
		centered = false,
		resourceType,
		className,
		regionalPricingNoteTargetId,
		previewPurchase = false,
	}: {
		pricingProps: Omit<CommerceProps, 'purchases'> & WorkshopOwnership
		resource: Cohort | MinimalWorkshop
		pricingOptions?: Partial<PricingOptions>
		pricingDataLoader: Promise<PricingData>
		centered?: boolean
		resourceType: string
		className?: string
		regionalPricingNoteTargetId?: string
		/** The `allowPurchase` preview override. Checkout ignores it. */
		previewPurchase?: boolean
	}) {
		const { coupon } = React.useContext(CouponContext)
		const preview = React.useContext(PreviewDeploymentContext)

		if (!pricingProps) {
			return null
		}

		const commerceProps = {
			...pricingProps,
			couponFromCode: pricingProps.couponFromCode ?? coupon,
			couponIdFromCoupon: pricingProps.couponIdFromCoupon ?? coupon?.id,
		}

		const product = pricingProps.products?.[0]

		if (!product || !isProductForSale(product)) return null
		if (typeof pricingProps.hasPurchasedCurrentProduct !== 'boolean' ||
			typeof pricingProps.hasPurchaseRecord !== 'boolean') return null

		const resourcePath = getResourcePath(resourceType, resource?.fields?.slug, 'view')
		const cancelUrl = checkoutCancelUrl(
			env.NEXT_PUBLIC_URL,
			preview ? `/${resourcePath.replace(/^\/+/, '')}` : `/${resourcePath}`,
			preview,
		)
		const defaultPricingOptions = {
			withTitle: true,
			withImage: false,
			withGuaranteeBadge: false,
			isLiveEvent: true,
			teamQuantityLimit:
				product.quantityAvailable >= 0 && product.quantityAvailable > 5
					? 5
					: product.quantityAvailable < 0
						? 100
						: product.quantityAvailable,
			isPPPEnabled: true,
			cancelUrl,
			...pricingOptions,
			...(preview ? { cancelUrl } : {}),
		}
		const { startsAt, timezone } = resource?.fields
		const tz = timezone || 'America/Los_Angeles'
		const nowInPT = new Date(
			formatInTimeZone(new Date(), tz, "yyyy-MM-dd'T'HH:mm:ssXXX"),
		)
		// Check if cohort has actually started (different from enrollment status)
		const hasStarted = startsAt ? new Date(startsAt) <= nowInPT : false

		const hasPurchasedCurrentProduct = pricingProps.hasPurchasedCurrentProduct
		const purchasedProductIds = pricingProps.hasPurchaseRecord ? [product.id] : []

		// The same exceptions as the sidebar widget, and an owner keeps their
		// invoice link whatever the window says.
		const enrollment = productEnrollmentPhase(product, new Date())
		const canShowPricing =
			enrollment === 'open' ||
			hasPurchasedCurrentProduct ||
			previewPurchase ||
			couponOpensSale(commerceProps.couponFromCode, product.id)

		return (
			<PriceCheckProvider purchasedProductIds={purchasedProductIds}>
				{hasStarted ? (
					<div className="font-heading flex w-full items-center justify-center py-5 text-lg font-medium">
						The Cohort Has Started
					</div>
				) : !canShowPricing ? (
					<p className={cn(TYPE.meta, 'text-muted-foreground')}>
						{enrollment === 'closed'
							? 'Enrollment is closed'
							: 'Enrollment isn’t open yet'}
					</p>
				) : (
					<PricingComponent
						centered={centered}
						resourceType={resourceType}
						hasPurchasedCurrentProduct={hasPurchasedCurrentProduct}
						commerceProps={commerceProps}
						product={product}
						quantityAvailable={product.quantityAvailable}
						pricingDataLoader={pricingDataLoader}
						pricingWidgetOptions={defaultPricingOptions}
						className={className}
						regionalPricingNoteTargetId={regionalPricingNoteTargetId}
					/>
				)}
			</PriceCheckProvider>
		)
	}
}

export const PurchasedTicketInfo = ({
	centered,
	resourceType,
}: {
	centered?: boolean
	resourceType: string
}) => {
	return (
		<div
			className={cn(
				'bg-primary/10 not-prose inline-flex flex-wrap items-center gap-1.5 rounded-md p-4 text-base sm:justify-start sm:text-lg',
				centered && 'justify-center',
			)}
		>
			<div className="inline-flex items-baseline gap-2 sm:items-center">
				<BadgeCheck className="text-primary size-4 flex-shrink-0 sm:size-5" />
				<p className="text-primary">
					{resourceType.charAt(0).toUpperCase() + resourceType.slice(1)}{' '}
					purchased.{' '}
					<Link
						target="_blank"
						href="/invoices"
						className="underline-offset-2 hover:underline"
					>
						<span className="inline-flex items-center gap-1 underline">
							Get Invoice
							<ExternalLink className="size-4" />
						</span>
					</Link>
				</p>
			</div>
		</div>
	)
}

/**
 * Pre-configured event pricing components using the HOC
 */

export const InlineBuyButton = withEventPricing(BuyButtonComponent)
