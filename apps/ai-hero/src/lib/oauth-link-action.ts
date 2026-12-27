import type { ConnectableOAuthProvider } from './oauth-link-cookie'
import { hashOAuthLinkSession } from '@/server/oauth-link-intent'

type AuthenticatedSession = {
	userId: string
	sessionToken: string
}

type OAuthAccountSwitchLoginDependencies = {
	signOut: (options: { redirectTo: string }) => Promise<unknown>
}

type OAuthAccountLinkRequestDependencies = {
	provider: ConnectableOAuthProvider
	getAuthenticatedSession: () =>
		| AuthenticatedSession
		| null
		| Promise<AuthenticatedSession | null>
	findAccount: (input: {
		userId: string
		provider: ConnectableOAuthProvider
	}) =>
		| { access_token?: string | null }
		| null
		| undefined
		| PromiseLike<{ access_token?: string | null } | null | undefined>
	issueIntent: (input: {
		targetUserId: string
		provider: ConnectableOAuthProvider
		sessionBinding: string
	}) => Promise<{ rawToken: string; expiresAt: Date }>
	writeIntentCookie: (input: {
		rawToken: string
		expiresAt: Date
	}) => void | Promise<void>
}

export function createOAuthAccountSwitchLogin({
	signOut,
}: OAuthAccountSwitchLoginDependencies) {
	return async function switchOAuthAccountLogin() {
		await signOut({ redirectTo: '/login?callbackUrl=/discord' })
	}
}

/**
 * The request takes no caller identity or provider. The provider is fixed where
 * the request is made, and the target user comes from trusted server state.
 */
export function createOAuthAccountLinkRequest({
	provider,
	getAuthenticatedSession,
	findAccount,
	issueIntent,
	writeIntentCookie,
}: OAuthAccountLinkRequestDependencies) {
	return async function requestOAuthAccountLink() {
		const session = await getAuthenticatedSession()
		if (!session) return { status: 'unauthenticated' as const }

		const existingAccount = await findAccount({
			userId: session.userId,
			provider,
		})
		if (existingAccount?.access_token) return { status: 'linked' as const }

		try {
			const issued = await issueIntent({
				targetUserId: session.userId,
				provider,
				sessionBinding: hashOAuthLinkSession(session.sessionToken),
			})
			await writeIntentCookie(issued)
			return { status: 'ready' as const }
		} catch {
			return { status: 'denied' as const }
		}
	}
}
