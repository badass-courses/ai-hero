import 'server-only'

import { cookies } from 'next/headers'
import { courseBuilderAdapter } from '@/db'

import { getServerAuthSession } from './auth'
import { createAuthenticatedOAuthLinkSessionResolver } from './oauth-link-session'

/**
 * Is this request signed in? `auth()` answers "signed out" when the session
 * could not be read, so ask the session table too. Throws when the two cannot
 * be told apart from a failure. Use it before acting on a "no".
 */
export async function isSignedInForSure(): Promise<boolean> {
	const getSessionAndUser =
		courseBuilderAdapter.getSessionAndUser?.bind(courseBuilderAdapter)
	if (!getSessionAndUser) throw new Error('Sessions cannot be read')
	const live = await createAuthenticatedOAuthLinkSessionResolver({
		getCookieStore: cookies,
		getSessionAndUser,
	})()
	if (!live) return false
	const { session } = await getServerAuthSession()
	if (session?.user?.id !== live.userId)
		throw new Error('A live session was not recognised')
	return true
}
