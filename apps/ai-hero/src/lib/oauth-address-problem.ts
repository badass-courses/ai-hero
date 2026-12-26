import type { ConnectableOAuthProvider } from './oauth-link-cookie'

export type OAuthAddressProblem =
	| 'NoEmail'
	| 'UnverifiedEmail'
	| 'UncheckedEmail'

/**
 * Why a provider account cannot start or join an AI Hero account by its email
 * address, or null when it can. Only an explicit `true` from the provider
 * counts as verified.
 */
export function oauthAddressProblem(
	provider: ConnectableOAuthProvider,
	profile: Record<string, unknown> | null | undefined,
): OAuthAddressProblem | null {
	// `getGithubProviderConfig` says so when GitHub did not show its list.
	if (provider === 'github' && profile?.emails_unread) return 'UncheckedEmail'
	const email = profile?.email
	if (typeof email !== 'string' || !email.trim()) return 'NoEmail'
	// GitHub's own profile has no such field; `getGithubProviderConfig` adds it.
	const verified =
		provider === 'discord' ? profile?.verified : profile?.email_verified
	return verified === true ? null : 'UnverifiedEmail'
}

export function oauthAddressProblemPath(
	provider: ConnectableOAuthProvider,
	problem: OAuthAddressProblem,
) {
	return `/login?error=${problem}&provider=${provider}`
}

/** What the login page says for that path; null for anything else. */
export function oauthAddressProblemMessage(
	error: string | null,
	provider: string | null,
): string | null {
	if (provider !== 'discord' && provider !== 'github') return null
	const name = provider === 'discord' ? 'Discord' : 'GitHub'
	// Only Discord can be connected to an account from inside AI Hero.
	const next =
		provider === 'discord'
			? 'Sign in with your email here, then connect Discord.'
			: 'Sign in with your email here.'
	if (error === 'UncheckedEmail')
		return `We couldn’t check the email address of your ${name} account. Try again, or sign in with your email here.`
	if (error === 'NoEmail')
		return `Your ${name} account has no email address. ${next}`
	if (error === 'UnverifiedEmail')
		return `Your ${name} account’s email address isn’t verified. ${next}`
	return null
}
