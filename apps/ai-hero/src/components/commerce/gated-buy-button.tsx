'use client'

import * as React from 'react'
import { PreviewDeploymentContext } from '@/components/preview-deployment-context'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { TYPE } from '@/components/landing/type'
import { env } from '@/env.mjs'
import {
	purchaseGate,
	type PurchaseGate,
} from '@/lib/c5-pricing/purchasability'

import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'
import { Button } from '@coursebuilder/ui'
import { cn } from '@coursebuilder/ui/utils/cn'

/** The current product's purchase gate, from the pricing context. */
export function usePurchaseGate(): PurchaseGate {
	const { formattedPrice } = Pricing.usePricing()
	return purchaseGate(formattedPrice)
}

/**
 * Says when the price shown is an upper bound, not the buyer's price. Renders
 * nothing for a chargeable price.
 *
 * It is a caption under the button, and it speaks to the one reader the bound
 * matters to. A signed-out visitor is shown the new-buyer price, which is what
 * a new buyer pays; only someone who has bought before can come out lower, so
 * the note asks them and gives them the way to find out. Signing in from here
 * comes back to this page, where the button then carries their own price.
 */
export function UpperBoundNote({ className }: { className?: string }) {
	const gate = usePurchaseGate()
	if (!gate.upperBound) return null
	return (
		<p
			// The guarantee line under it is `metaSm` too: one size and one ink
			// for the two captions under the button.
			className={cn(TYPE.metaSm, 'text-muted-foreground text-center', className)}
			data-upper-bound=""
		>
			{gate.kind === 'sign-in' ? (
				<>
					Returning student?{' '}
					<React.Suspense fallback={<SignInLink />}>
						<SignInLinkWithQuery />
					</React.Suspense>{' '}
					to see your price.
				</>
			) : (
				'You will pay this price or less.'
			)}
		</p>
	)
}

/** The note's way in: the login page, set to come back to this page. */
function SignInLink({ search }: { search?: string }) {
	const pathname = usePathname() ?? '/'
	const here = search ? `${pathname}?${search}` : pathname
	return (
		<Link
			href={`/login?callbackUrl=${encodeURIComponent(here)}`}
			className="text-foreground font-medium underline underline-offset-4 hover:no-underline"
		>
			Sign in
		</Link>
	)
}

/**
 * The same link, carrying the query string too, so a coupon or a gift link
 * is still on the page the buyer comes back to. Reading the query suspends on
 * a prerendered page, which is why the note falls back to the plain link.
 */
function SignInLinkWithQuery() {
	return <SignInLink search={useSearchParams()?.toString()} />
}

/** Where a regional ticket holder asks for unrestricted access. */
export const regionalUpgradeHref = () =>
	`mailto:${env.NEXT_PUBLIC_SUPPORT_EMAIL}?subject=${encodeURIComponent(
		'Upgrade my regional ticket',
	)}`

/**
 * What a buyer who holds a region-restricted ticket sees instead of Buy Now.
 * There is no self-serve upgrade; support upgrades the ticket.
 */
export function RegionalUpgradeSupport({
	className,
	label = 'Contact support to upgrade',
}: {
	className?: string
	label?: string
}) {
	return (
		<div className="flex w-full flex-col items-center gap-2">
			<p className="text-muted-foreground text-center text-sm">
				You have a regional ticket. Support can upgrade it to full access.
			</p>
			<a
				className={cn(
					'bg-primary text-primary-foreground flex h-14 w-full items-center justify-center rounded px-4 py-4 text-center text-base font-medium',
					className,
				)}
				href={regionalUpgradeHref()}
				data-purchase-gate="support"
			>
				{label}
			</a>
		</div>
	)
}

/**
 * `Pricing.BuyButton`, disabled when the authoritative decision has no
 * purchasable price. The stock button only knows pending, error and sold out.
 */
export function GatedBuyButton({
	className,
	children,
	asChild,
}: {
	className?: string
	children?: React.ReactNode
	asChild?: boolean
}) {
	const gate = usePurchaseGate()
	if (React.useContext(PreviewDeploymentContext)) return null
	if (gate.kind === 'support')
		return <RegionalUpgradeSupport className={className} label={gate.label} />
	if (gate.kind === 'blocked') {
		return (
			<>
				<Button
					className={cn(
						'bg-primary text-primary-foreground flex h-14 w-full items-center justify-center rounded px-4 py-4 text-center text-base font-medium disabled:cursor-not-allowed disabled:opacity-50',
						className,
					)}
					type="button"
					size="lg"
					disabled
					data-purchase-gate="blocked"
				>
					{gate.label}
				</Button>
				<UpperBoundNote className="mt-2.5" />
			</>
		)
	}
	if (gate.kind === 'sign-in') {
		return (
			<>
				<Pricing.BuyButton className={className} asChild={asChild}>
					{children}
				</Pricing.BuyButton>
				<UpperBoundNote className="mt-2.5" />
			</>
		)
	}
	return (
		<Pricing.BuyButton className={className} asChild={asChild}>
			{children}
		</Pricing.BuyButton>
	)
}
