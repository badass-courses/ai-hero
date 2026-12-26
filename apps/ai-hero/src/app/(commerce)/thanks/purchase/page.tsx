import * as React from 'react'
import { Suspense } from 'react'
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import LayoutClient from '@/components/layout-client'
import { maskEmail } from '@/lib/acceptance-link-view'
import { purchaseArtwork } from '@/lib/purchase-artwork'
import { DifferentAccountNotice } from '../../_components/different-account-notice'
import { PostPurchaseShell } from '../../_components/post-purchase-shell'
import { PostPurchaseArrival } from '../../_components/post-purchase-arrival'
import { PostPurchaseLoginLink } from '../../_components/post-purchase-login-link'
import { PostPurchaseIconBadge } from '../../_components/post-purchase-icon'
import { PostPurchaseDelayedPayment } from '../../_components/post-purchase-delayed-payment'
import { readDelayedPaymentState } from './read-delayed-payment-state'
import { getPurchaseThanksDetails } from './purchase-thanks-details'
import { courseBuilderAdapter } from '@/db'
import { env } from '@/env.mjs'
import {
	isAnonymousReceiptFresh,
	isPurchaseOwner,
	thanksViewerState,
} from '@/lib/purchase-viewer'
import {
	cancelPurchaseTransfer,
	getPurchaseTransferForPurchaseId,
	initiatePurchaseTransfer,
} from '@/purchase-transfer/purchase-transfer-actions'
import { isTransferablePurchase } from '@/purchase-transfer/transfer-lifecycle'
import { getServerAuthSession } from '@/server/auth'
import { TYPE } from '@/components/landing/type'
import { PurchaseStatusPoller } from './purchase-status-poller'
import {
	PURCHASE_GHOST_BUTTON,
	PurchaseCard,
	PurchaseCardSection,
	PurchaseColumn,
	PurchaseHeading,
	PurchaseRows,
} from '../../_components/post-purchase-parts'
import {
	PurchaseInviteTeam,
	PurchaseInvoiceRow,
	PurchaseTransferRow,
} from '../../_components/post-purchase-receipt'

import type { Purchase } from '@coursebuilder/core/schemas'
import { cn } from '@coursebuilder/ui/utils/cn'
import {
	EXISTING_BULK_COUPON,
	INDIVIDUAL_TO_BULK_UPGRADE,
	NEW_BULK_COUPON,
	NEW_INDIVIDUAL_PURCHASE,
} from '@coursebuilder/core/schemas/purchase-type'

export const maxDuration = 100

/**
 * Server component that validates a Stripe checkout session and renders the
 * thank-you experience or redirects once the purchase is created.
 *
 * @param props - Route props containing purchase session identifiers
 */
export default async function ThanksPurchasePage(props: {
	searchParams: Promise<{
		session_id: string
		provider: string
		ready?: string
	}>
}) {
	const searchParams = await props.searchParams
	await headers()

	const { session_id, ready } = searchParams

	if (!session_id || !session_id.startsWith('cs_')) {
		notFound()
	}

	if (
		typeof courseBuilderAdapter.getPurchaseByCheckoutSessionId !== 'function'
	) {
		throw new Error('Checkout session purchase lookup is unavailable')
	}

	const purchase =
		await courseBuilderAdapter.getPurchaseByCheckoutSessionId(session_id)

	if (!purchase?.id) {
		// A bank transfer completes checkout unpaid; the purchase only lands when
		// the money does, so say that instead of polling for it.
		const payment = await readDelayedPaymentState(session_id)
		if (payment.kind !== 'not_delayed') {
			return (
				<PostPurchaseDelayedPayment
					state={payment}
					supportEmail={env.NEXT_PUBLIC_SUPPORT_EMAIL}
				/>
			)
		}
		return <PurchaseProcessingPage session_id={session_id} />
	}

	const token = await getServerAuthSession()
	const viewerUser = token?.session?.user
	if (
		!viewerUser?.id &&
		!isAnonymousReceiptFresh({ createdAt: purchase.createdAt, now: Date.now() })
	) {
		return <SignInToViewPurchase sessionId={session_id} />
	}

	// While the details load, the card already names what was bought, so a
	// return from the waiting screen keeps the hand-over card it was showing.
	const product = await courseBuilderAdapter.getProduct(purchase.productId)
	return (
		<Suspense
			fallback={
				<PostPurchaseShell
					step="opening"
					title={product?.name ?? purchase.product?.name}
					image={purchaseArtwork(product)}
				/>
			}
		>
			<PurchaseThanksPageLoaded
				session_id={session_id}
				ready={ready === '1'}
				viewerUser={viewerUser}
			/>
		</Suspense>
	)
}

function PurchaseProcessingPage({ session_id }: { session_id: string }) {
	return <PurchaseStatusPoller sessionId={session_id} />
}

function SignInToViewPurchase({ sessionId }: { sessionId: string }) {
	const receipt = `/thanks/purchase?${new URLSearchParams({ session_id: sessionId })}`
	const login = `/login?${new URLSearchParams({ callbackUrl: receipt })}`
	return (
		<LayoutClient withContainer>
			<main>
				<PurchaseColumn>
					<PurchaseCard>
						<PurchaseCardSection className="flex flex-col items-start gap-3">
							<h1 className={cn(TYPE.panelTitle, 'text-balance')}>
								Sign in to view your purchase
							</h1>
							<p className={cn(TYPE.metaProse, 'text-muted-foreground')}>
								Use the email address you checked out with.
							</p>
							<Link href={login} className={PURCHASE_GHOST_BUTTON}>
								Sign in
							</Link>
						</PurchaseCardSection>
					</PurchaseCard>
				</PurchaseColumn>
			</main>
		</LayoutClient>
	)
}

async function PurchaseThanksPageLoaded({
	session_id,
	ready,
	viewerUser,
}: {
	session_id: string
	ready: boolean
	viewerUser: { id?: string; email?: string | null } | null | undefined
}) {
	const result = await getPurchaseThanksDetails(session_id, {
		maxRetries: ready ? 5 : 1,
	})

	if (
		'paymentSucceededButProcessingFailed' in result ||
		'processingUnconfirmed' in result
	) {
		// The purchase row was found before this check ran, and the webhook only
		// writes it once checkout completes, so payment stands even when the
		// details lookup gives up. The hand-over already said so; keep saying it.
		return (
			<PostPurchaseShell
				step="failed"
				paymentConfirmed
				supportEmail={env.NEXT_PUBLIC_SUPPORT_EMAIL}
			/>
		)
	}

	const {
		purchase,
		email,
		seatsPurchased,
		purchaseType,
		bulkCouponId,
		product,
		stripeProductName,
		redemptionsLeft,
	} = result

	const viewer = thanksViewerState({
		viewerUserId: viewerUser?.id,
		isOwner: isPurchaseOwner({
			viewerUserId: viewerUser?.id,
			viewerEmail: viewerUser?.email,
			purchaseOwnerId: purchase.userId,
			purchaseEmail: email,
		}),
	})

	if (viewer === 'different-account') {
		// A signed-in stranger gets no product, email, invoice or invite link.
		return (
			<LayoutClient withContainer>
				<DifferentAccountNotice
					viewerEmail={viewerUser?.email}
					signOutCallbackUrl={`/thanks/purchase?session_id=${encodeURIComponent(session_id)}`}
				/>
			</LayoutClient>
		)
	}

	if (viewer === 'owner') {
		const destination = new URLSearchParams({
			purchaseId: purchase.id,
			buyPathId: session_id,
			buyPathWaited: ready ? '1' : '0',
		})
		return redirect('/welcome?' + destination)
	}

	// The invite and invoice use client components. Don't serialize the buyer's
	// user record or private purchase fields alongside the masked address.
	const bulkCoupon: Purchase['bulkCoupon'] = purchase.bulkCoupon
	const receiptPurchase: Purchase = {
		id: purchase.id,
		productId: purchase.productId,
		createdAt: purchase.createdAt,
		totalAmount: purchase.totalAmount,
		status: purchase.status,
		merchantChargeId: purchase.merchantChargeId,
		fields: {},
		bulkCoupon: bulkCoupon && {
			...bulkCoupon,
			fields: {},
			bulkPurchases: [],
			redeemedBulkCouponPurchases: [],
		},
	}

	// Session-only authority: an anonymous post-purchase visitor sees no
	// transfer management until the signed purchase capability lands (AIH-223).
	const purchaseUserTransfers = await getPurchaseTransferForPurchaseId({
		id: purchase.id,
	})
	const seats = (count: number, more: boolean) => (
		<>
			Your purchase is for <strong className="text-foreground">{count}</strong>
			{more ? ' additional' : ''} seat{count > 1 && 's'}. You can always add
			more seats later when your team grows.
		</>
	)
	let eyebrow = 'Thank you for purchasing'
	let name =
		stripeProductName || product?.name || process.env.NEXT_PUBLIC_SITE_TITLE
	let description: React.ReactElement | null = null
	let withLoginLink = false
	let withInviteTeam = true

	switch (purchaseType) {
		case NEW_INDIVIDUAL_PURCHASE:
			withLoginLink = true
			withInviteTeam = false
			break
		case NEW_BULK_COUPON:
			description = seats(seatsPurchased, false)
			withLoginLink = true
			break
		case EXISTING_BULK_COUPON:
		case INDIVIDUAL_TO_BULK_UPGRADE:
			eyebrow = 'More seats added to'
			name = product?.name || process.env.NEXT_PUBLIC_SITE_TITLE || name
			description = seats(seatsPurchased, true)
			break
	}
	const oneSeat = withInviteTeam && receiptPurchase.bulkCoupon?.maxUses === 1
	const loginLink = withLoginLink ? (
		<PurchaseCardSection>
			<PostPurchaseLoginLink
				email={maskEmail(email)}
				supportEmail={env.NEXT_PUBLIC_SUPPORT_EMAIL}
				{...(oneSeat && { toDo: 'claim the seat for yourself and start' })}
			/>
		</PurchaseCardSection>
	) : null
	return (
		<PostPurchaseShell
			step={withLoginLink ? 'email' : 'ready'}
			teamSeat={oneSeat}
			paymentConfirmed
			handover
		>
			<PostPurchaseArrival
				destination="login_link"
				checkoutSessionId={session_id}
				purchaseWasPolled={ready}
			/>
			<PurchaseCard>
				<PurchaseCardSection>
					<PurchaseHeading
						artwork={purchaseArtwork(product)}
						badge={
							withLoginLink ? null : (
								<PostPurchaseIconBadge kind="ready" size="sm" />
							)
						}
						eyebrow={eyebrow}
						title={name}
					>
						{description ? (
							<p className={cn(TYPE.metaProse, 'text-muted-foreground')}>
								{description}
							</p>
						) : null}
					</PurchaseHeading>
				</PurchaseCardSection>
				{/* One seat is often for the buyer, so their own way in comes first. */}
				{oneSeat ? loginLink : null}
				{withInviteTeam ? (
					<PurchaseCardSection>
						<PurchaseInviteTeam
							purchase={receiptPurchase}
							disabled={!redemptionsLeft}
						/>
					</PurchaseCardSection>
				) : null}
				{oneSeat ? null : loginLink}
			</PurchaseCard>
			<PurchaseRows>
				<PurchaseInvoiceRow
					purchase={receiptPurchase}
					productName={stripeProductName}
				/>
				{isTransferablePurchase(purchase) ? (
					<PurchaseTransferRow
						onTransferInitiated={async () => {
							'use server'
							revalidatePath('/thanks/purchase')
						}}
						purchaseUserTransfers={purchaseUserTransfers}
						cancelPurchaseTransfer={cancelPurchaseTransfer}
						initiatePurchaseTransfer={initiatePurchaseTransfer}
					/>
				) : null}
			</PurchaseRows>
		</PostPurchaseShell>
	)
}
