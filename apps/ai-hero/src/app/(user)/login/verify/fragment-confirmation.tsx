'use client'

import * as React from 'react'
import Link from 'next/link'
import {
	callbackPath,
	consumeMagicLinkFragment,
	isSameEmail,
	type MagicLinkFragment,
} from '@/server/magic-link-fragment'

import { Button } from '@coursebuilder/ui/primitives/button'

/**
 * Confirm UI for the fragment login link (`/login/verify#token=...`). The
 * fragment is read once and removed from the address bar at once; confirming
 * posts the fields in the body, never in a URL.
 *
 * Somebody already signed in as the person it was sent to needs no link, so
 * they go straight to where it points and it stays unused. The older links do
 * the same on the server (see `createMagicLinkGetHandler`).
 */
export function FragmentConfirmation({
	action,
	signedInEmail,
	siteUrl,
	goTo = (path) => window.location.replace(path),
}: {
	action: string
	signedInEmail?: string | null
	siteUrl?: string
	goTo?: (path: string) => void
}) {
	const [state, setState] = React.useState<
		MagicLinkFragment | 'pending' | 'expired'
	>('pending')

	const consumed = React.useRef(false)
	React.useEffect(() => {
		// Strict Mode replays effects; the sessionStorage handoff is one-shot.
		if (consumed.current) return
		consumed.current = true
		const link = consumeMagicLinkFragment(window)
		if (link && isSameEmail(signedInEmail, link.email))
			return goTo(callbackPath(link.callbackUrl, siteUrl))
		setState(link ?? 'expired')
	}, [goTo, signedInEmail, siteUrl])

	if (state === 'pending') {
		return (
			<p className="text-muted-foreground mt-4 max-w-md text-lg">
				Checking your login link…
			</p>
		)
	}

	if (state === 'expired') {
		return (
			<>
				<p className="text-muted-foreground mt-4 max-w-md text-lg">
					This login link expired. Request a fresh link to continue.
				</p>
				<Button asChild size="lg" className="mt-8">
					<Link href="/login">Get a new login link</Link>
				</Button>
			</>
		)
	}

	return (
		<>
			<p className="text-muted-foreground mt-4 max-w-md text-lg">
				Press continue to use this one-time login link.
			</p>
			<form action={action} method="post" className="mt-8">
				<input type="hidden" name="token" value={state.token} />
				<input type="hidden" name="email" value={state.email} />
				{state.callbackUrl ? (
					<input type="hidden" name="callbackUrl" value={state.callbackUrl} />
				) : null}
				<Button type="submit" size="lg">
					Continue to AI Hero
				</Button>
			</form>
		</>
	)
}
