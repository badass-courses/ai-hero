import Link from 'next/link'

import { PostPurchaseIconBadge } from './post-purchase-icon'
import { PurchaseNextStep } from './post-purchase-parts'

/**
 * The one thing a buyer without a session has left to do. It replaces the
 * shared kit's login-link block, which said it three times over (a "Final
 * step" label, a headline, then a paragraph repeating the address).
 */
export function PostPurchaseLoginLink({
	email,
	supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL,
	signInTo,
	toDo = 'start learning',
}: {
	email?: string | null
	supportEmail?: string
	/**
	 * Set when the email failed or was slow: they sign in to get a new link, and
	 * land here after.
	 */
	signInTo?: string
	/** What signing in lets them do. */
	toDo?: string
}) {
	if (signInTo)
		return (
			<PurchaseNextStep
				icon={<PostPurchaseIconBadge kind="email" />}
				title="Your seat is saved. Sign in to start"
				action={
					<Link
						href={`/login?callbackUrl=${encodeURIComponent(signInTo)}`}
						className="font-semibold underline"
					>
						Sign in
					</Link>
				}
			>
				<p>
					We couldn't confirm your login email was sent. Sign in with{' '}
					{email ? (
						<strong className="text-foreground font-semibold break-all">
							{email}
						</strong>
					) : (
						'the address you used'
					)}{' '}
					and we'll email you a new link.
				</p>
			</PurchaseNextStep>
		)
	return (
		<PurchaseNextStep
			icon={<PostPurchaseIconBadge kind="email" />}
			title="Open the login link we emailed you"
		>
			<p>
				Sent to{' '}
				{email ? (
					<strong className="text-foreground font-semibold break-all">
						{email}
					</strong>
				) : (
					'your inbox'
				)}
				{supportEmail ? (
					<>
						{' '}
						from{' '}
						<strong className="text-foreground font-semibold">
							{supportEmail}
						</strong>
					</>
				) : null}
				. It signs you in so you can {toDo}.
			</p>
		</PurchaseNextStep>
	)
}
