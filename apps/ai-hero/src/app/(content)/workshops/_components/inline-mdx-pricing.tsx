'use client'

import React from 'react'
import { inlineBuyLabel } from '@/lib/pricing-decisions'
import Link from 'next/link'
import { GatedBuyButton } from '@/components/commerce/gated-buy-button'
import Spinner from '@/components/spinner'
import { formatPrice } from '@/utils/format-price'
import { BadgeCheck, ExternalLink } from 'lucide-react'

import { usePricing } from '@coursebuilder/commerce-next/pricing/pricing-context'
import { cn } from '@coursebuilder/ui/utils/cn'

import { WORKSHOP_CTA_BUTTON } from './workshop-cta-button'

export const Buy = ({ className }: { className?: string }) => {
	const { formattedPrice, status, isSoldOut } = usePricing()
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
								{formatPrice(finalPrice)}
							</span>
							{savings > 0 && !isSoldOut && (
								<span className="ml-1.5 font-normal line-through opacity-60">
									{formatPrice(fullPrice)}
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
