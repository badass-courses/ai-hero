import * as React from 'react'
import Link from 'next/link'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import LayoutClient from '@/components/layout-client'
import { courseBuilderAdapter } from '@/db'
import { env } from '@/env.mjs'
import { purchaseArtwork } from '@/lib/purchase-artwork'

import { PostPurchaseIconBadge } from '../../_components/post-purchase-icon'
import { PostPurchaseLoginLink } from '../../_components/post-purchase-login-link'
import {
	PurchaseCard,
	PurchaseCardSection,
	PurchaseColumn,
	PurchaseHeading,
	PurchaseNextStep,
} from '../../_components/post-purchase-parts'

/**
 * Where a teammate lands after claiming a seat while signed out (signed in,
 * the redeem dialog sends them to `/welcome`). Same card as the purchase
 * screens: the course, then the login link to open.
 *
 * Two reads: the purchase with its user, and the product for its name and
 * artwork.
 *
 * `email=unsent` means the claim worked but its login email failed or was slow,
 * so the page can't promise one.
 *
 * A seat that was refunded, transferred or otherwise stopped says so instead.
 */
const ThanksRedeem = async (props: {
	searchParams: Promise<{ purchaseId: string; email?: string }>
}) => {
	const searchParams = await props.searchParams
	await headers()

	const purchase = await courseBuilderAdapter.getPurchaseWithUser(
		searchParams.purchaseId,
	)

	if (!purchase?.user?.email) {
		return notFound()
	}

	const product = await courseBuilderAdapter.getProduct(purchase.productId)
	const stands = ['Valid', 'Restricted'].includes(purchase.status)
	const course = product?.name || 'Your course'
	const supportEmail = env.NEXT_PUBLIC_SUPPORT_EMAIL

	return (
		<LayoutClient withContainer>
			<main className="min-h-[calc(100vh-var(--nav-height))]">
				<PurchaseColumn>
					<PurchaseCard>
						<PurchaseCardSection>
							<PurchaseHeading
								artwork={purchaseArtwork(product)}
								badge={
									stands ? (
										<PostPurchaseIconBadge kind="ready" size="sm" />
									) : null
								}
								eyebrow={stands ? 'Team seat claimed' : course}
								title={stands ? course : 'This seat is not active'}
							/>
						</PurchaseCardSection>
						<PurchaseCardSection>
							{stands ? (
								<PostPurchaseLoginLink
									// The way a claim writes addresses.
									email={purchase.user.email.toLowerCase()}
									supportEmail={supportEmail}
									signInTo={
										searchParams.email === 'unsent'
											? `/welcome?purchaseId=${encodeURIComponent(purchase.id)}`
											: undefined
									}
								/>
							) : (
								<PurchaseNextStep
									icon={<PostPurchaseIconBadge kind="email" />}
									title="Think this is a mistake?"
									action={
										<Link href="/login" className="font-semibold underline">
											Sign in
										</Link>
									}
								>
									<p>
										Email{' '}
										<a href={`mailto:${supportEmail}`} className="underline">
											{supportEmail}
										</a>{' '}
										and we'll look into it.
									</p>
								</PurchaseNextStep>
							)}
						</PurchaseCardSection>
					</PurchaseCard>
				</PurchaseColumn>
			</main>
		</LayoutClient>
	)
}

export default ThanksRedeem
