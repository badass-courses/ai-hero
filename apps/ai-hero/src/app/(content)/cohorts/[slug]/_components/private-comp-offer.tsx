'use client'

import { useState, useSyncExternalStore, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { BROWSER_COMP_CLAIM } from '@/lib/coupon-batches/namespace'
import { OUR_ADDRESS_MESSAGE, OUR_ADDRESS_REASON } from '@/lib/login-email'

const NOT_CLAIMED =
	'This seat could not be claimed. If you already enrolled, check your account.'

// The JSON claim handler must be attached before a form can be submitted.
const subscribeToHydration = () => () => {}
const clientSnapshot = () => true
const serverSnapshot = () => false

export function PrivateCompOffer({
	productId,
	path,
	email,
}: {
	productId: string
	path: string
	email?: string | null
}) {
	const router = useRouter()
	const hydrated = useSyncExternalStore(
		subscribeToHydration,
		clientSnapshot,
		serverSnapshot,
	)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	// Some old accounts have an address the browser's check refuses.
	const [ownAddress, setOwnAddress] = useState(Boolean(email))
	async function claim(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (pending) return
		const email = new FormData(event.currentTarget).get('email')
		setPending(true)
		setError(null)
		let problem = NOT_CLAIMED
		try {
			const response = await fetch('/api/coursebuilder/redeem/coupon', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					couponId: BROWSER_COMP_CLAIM,
					email,
					productIds: [productId],
				}),
			})
			if (response.ok) {
				const result = await response.json()
				if (result.purchase?.id && !result.error) {
					const id = encodeURIComponent(result.purchase.id)
					if (result.redeemingForCurrentUser)
						await fetch('/api/auth/session?update').catch(() => {})
					router.push(
						result.redeemingForCurrentUser
							? `/welcome?purchaseId=${id}`
							: `/thanks/redeem?purchaseId=${id}${result.emailSent === false ? '&email=unsent' : ''}`,
					)
					return
				}
				if (result.error?.message === OUR_ADDRESS_REASON)
					problem = OUR_ADDRESS_MESSAGE
			}
		} catch {
			// Do not log request or response data from this claim.
		}
		setError(problem)
		setPending(false)
	}
	return (
		<section data-private-comp-offer="" className="flex flex-col gap-4 p-5">
			<h2 className="text-xl font-semibold">Complimentary enrollment</h2>
			<p className="text-2xl font-semibold">$0</p>
			{hydrated ? (
				<form
					method="post"
					onSubmit={claim}
					noValidate={ownAddress}
					className="flex flex-col gap-2"
				>
					<label htmlFor="private-comp-email">Email address</label>
					<input
						className="rounded border px-3 py-2"
						id="private-comp-email"
						name="email"
						type="email"
						defaultValue={email ?? ''}
						onChange={(event) => setOwnAddress(event.target.value === email)}
						required
					/>
					<button
						className="bg-primary text-primary-foreground rounded px-4 py-2 font-semibold"
						type="submit"
						disabled={pending}
					>
						{pending ? 'Claiming…' : 'Claim your seat'}
					</button>
				</form>
			) : (
				<p>Loading claim form…</p>
			)}
			{error ? <p role="alert">{error}</p> : null}
			{!email ? (
				<Link href={`/login?callbackUrl=${encodeURIComponent(path)}`}>
					Sign in
				</Link>
			) : null}
		</section>
	)
}
