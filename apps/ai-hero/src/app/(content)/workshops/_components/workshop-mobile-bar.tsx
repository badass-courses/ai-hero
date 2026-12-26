'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { WorkshopUsedCouponNotice } from '@/components/commerce/used-coupon-notice'

import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'
import type { CommerceProps } from '@coursebuilder/commerce/types'

import { Buy } from './inline-mdx-pricing'
import { RegionalPricingNote } from './regional-pricing-note'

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
 * The phone bar's buy button. It renders inside the card's own `Pricing.Root`,
 * so the regional box, the team seats and a coupon change both prices at once,
 * and both buttons place the same order.
 */
export function MobileBarBuy({
	productId,
	coupon,
}: {
	productId: string
	coupon?: CommerceProps['couponFromCode']
}) {
	const { isPreviouslyPurchased } = Pricing.usePricing()
	// The card has nothing to buy then either.
	if (isPreviouslyPurchased) return null
	return (
		<InMobileBar>
			<div className="flex items-start justify-start">
				<Pricing.Product>
					<Buy
						resourceType="workshop"
						className="**:data-divider:mx-1 **:data-label:text-sm h-11 shrink-0 gap-2 px-5"
					/>
				</Pricing.Product>
				<WorkshopUsedCouponNotice coupon={coupon} productId={productId} />
			</div>
			<RegionalPricingNote targetId="buy" />
		</InMobileBar>
	)
}
