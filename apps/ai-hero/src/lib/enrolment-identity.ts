import 'server-only'

import { getSubscriberFromCookie } from '@/lib/convertkit'
import { getServerAuthSession } from '@/server/auth'

export type EnrolmentIdentity = {
	email: string
	name?: string
	/** Which source answered. Log it — the two fail for different reasons. */
	via: 'cookie' | 'session'
}

/**
 * Who to enrol, for any one-click ask (course, waitlist, interest).
 *
 * A SIGNED-IN reader is identified. They logged in from a link sent to that
 * address, which is stronger evidence than an address typed into a form — so
 * showing them a name-and-email field asks a known person to prove something
 * they have already proved. Every CTA that collects an email has this bug until
 * it uses this.
 *
 * Without a session, there is no one-click enrolment identity. Signed-out
 * readers use the signup form and its confirmation flow. A cookie may supply
 * a snapshot only when its address matches the authenticated account.
 */
export async function resolveEnrolmentIdentity(): Promise<{
	identity: EnrolmentIdentity | null
	/** Only a cookie record for this identity; safe for caller fallbacks/writes. */
	subscriber: Awaited<ReturnType<typeof getSubscriberFromCookie>> | null
}> {
	const auth = await getServerAuthSession().catch(() => null)
	const email = auth?.session?.user?.email
	if (!email?.trim()) return { identity: null, subscriber: null }

	const subscriber = await getSubscriberFromCookie().catch(() => null)
	const cookieMatchesSession =
		subscriber?.email_address?.trim().toLowerCase() ===
		email.trim().toLowerCase()

	if (subscriber?.email_address && cookieMatchesSession) {
		return {
			identity: {
				email: subscriber.email_address,
				name: subscriber.first_name ?? undefined,
				via: 'cookie',
			},
			subscriber,
		}
	}

	return {
		identity: {
			email,
			name: auth?.session?.user?.name ?? undefined,
			via: 'session',
		},
		// Never let a caller fall back to, refresh, or enqueue the old Kit record
		// under the session address. A provider response can refresh it instead.
		subscriber: null,
	}
}

/**
 * True when the reader is signed in as this identity's address: they proved
 * it by logging in. A Kit cookie alone proves nothing.
 */
export async function isSignedInAs(identity: {
	email: string
	via: string
}): Promise<boolean> {
	if (identity.via === 'session') return true
	const auth = await getServerAuthSession().catch(() => null)
	const sessionEmail = auth?.session?.user?.email?.trim().toLowerCase()
	return Boolean(
		sessionEmail && sessionEmail === identity.email.trim().toLowerCase(),
	)
}
