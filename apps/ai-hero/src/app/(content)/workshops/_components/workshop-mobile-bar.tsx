'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { WorkshopUsedCouponNotice } from '@/components/commerce/used-coupon-notice'

import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'
import type { CommerceProps } from '@coursebuilder/commerce/types'

import { Buy } from './inline-mdx-pricing'
import { RegionalPricingNote } from './regional-pricing-note'
import { InPageText } from './text-buy-slots'

/** Where the phone bar keeps its buy button, once that bar is on the page. */
export const MobileBarSlot = React.createContext<HTMLElement | null>(null)

/**
 * Renders into the phone bar of the sidebar this sits in, and nowhere on a
 * page without one.
 */
export function InMobileBar({ children }: { children: React.ReactNode }) {
	const slot = React.useContext(MobileBarSlot)
	return slot ? createPortal(children, slot) : null
}

/**
 * The buy buttons outside the card: the phone bar's, and those in the page's
 * text. They render inside the card's own `Pricing.Root`, so the regional box,
 * the team seats and a coupon change every price at once, and every button
 * places the same order.
 */
export function BuyOutsideCard({
	productId,
	coupon,
}: {
	productId: string
	coupon?: CommerceProps['couponFromCode']
}) {
	const { isPreviouslyPurchased } = Pricing.usePricing()
	// The card has nothing to buy then either.
	if (isPreviouslyPurchased) return null
	const buy = (className?: string) => (
		<div className="flex items-start justify-start">
			<Pricing.Product>
				<Buy className={className} />
			</Pricing.Product>
			<WorkshopUsedCouponNotice coupon={coupon} productId={productId} />
		</div>
	)
	return (
		<>
			<InMobileBar>
				{buy(
					'**:data-divider:mx-1 **:data-label:text-sm h-11 shrink-0 gap-2 px-5',
				)}
				<RegionalPricingNote targetId="buy" />
			</InMobileBar>
			<InPageText>{buy()}</InPageText>
		</>
	)
}
