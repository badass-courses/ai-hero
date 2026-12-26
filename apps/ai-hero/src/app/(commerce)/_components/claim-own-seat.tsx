'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { User } from 'lucide-react'

import { redeemFullPriceCoupon } from '@coursebuilder/commerce-next/utils/redeem-full-price-coupon'

import {
	PURCHASE_PRIMARY_BUTTON,
	PurchaseNextStep,
} from './post-purchase-parts'

/**
 * The buyer of a team seat takes it themselves. They bought it signed in, so one
 * click claims it. Then the page reloads with the way into the course, or
 * `openWelcome` goes to the page that has it.
 */
export function ClaimOwnSeat({
	email,
	couponId,
	productId,
	seatsLeft = 1,
	openWelcome = false,
	supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL,
}: {
	email: string
	couponId: string
	productId: string
	seatsLeft?: number
	openWelcome?: boolean
	supportEmail?: string
}) {
	const router = useRouter()
	const [isClaiming, setClaiming] = React.useState(false)
	const [failed, setFailed] = React.useState(false)

	const claim = async () => {
		setClaiming(true)
		setFailed(false)
		// A refusal can be null, a plain string or no answer at all.
		const result = await redeemFullPriceCoupon({
			email,
			couponId,
			productIds: [productId],
			sendEmail: false,
		}).catch(() => null)
		if (!result?.purchase || result.error) {
			setFailed(true)
			setClaiming(false)
			return
		}
		await fetch('/api/auth/session?update').catch(() => null)
		if (openWelcome) router.push(`/welcome?purchaseId=${result.purchase.id}`)
		else router.refresh()
	}

	return (
		<PurchaseNextStep
			icon={
				<span
					aria-hidden="true"
					className="bg-muted text-foreground inline-flex size-10 shrink-0 items-center justify-center rounded-full"
				>
					<User className="size-4" />
				</span>
			}
			title={
				seatsLeft > 1
					? 'Is one of these seats for you?'
					: 'Is this seat for you?'
			}
			action={
				<button
					type="button"
					onClick={claim}
					disabled={isClaiming}
					className={`${PURCHASE_PRIMARY_BUTTON} cursor-pointer disabled:pointer-events-none disabled:opacity-60`}
				>
					{isClaiming ? 'Claiming your seat...' : 'Claim it for yourself'}
				</button>
			}
		>
			{failed ? (
				<p role="alert" className="text-destructive">
					We couldn't claim the seat. Please try again. If it keeps happening,
					write to {supportEmail}.
				</p>
			) : (
				<p>Claim it and you can start right away.</p>
			)}
		</PurchaseNextStep>
	)
}
