import type { ConnectableOAuthProvider } from './oauth-link-cookie'

/** Why connecting a provider to a signed-in account did not finish. */
export type OAuthLinkResult =
	| 'cancelled'
	| 'denied'
	| 'expired'
	| 'account-conflict'

/** Discord is connected on its own page, GitHub on the profile. */
export function oauthLinkResultPath(
	provider: ConnectableOAuthProvider,
	result: OAuthLinkResult,
) {
	return provider === 'github'
		? `/profile?github=${result}`
		: `/discord?link=${result}`
}

const GITHUB_MESSAGES: Record<OAuthLinkResult, string> = {
	cancelled: 'GitHub isn’t connected yet. You can try again.',
	denied: 'We couldn’t connect GitHub. Try again.',
	expired: 'That took too long, so GitHub isn’t connected. Try again.',
	'account-conflict':
		'That GitHub account is already connected to another AI Hero account. To move it here, log out, log in with GitHub and press Disconnect on that profile. Then log back in to this account and connect it.',
}

/** What the profile says for `?github=`; null for anything else. */
export function githubLinkMessage(
	result: string | string[] | undefined,
): string | null {
	return typeof result === 'string' && Object.hasOwn(GITHUB_MESSAGES, result)
		? GITHUB_MESSAGES[result as OAuthLinkResult]
		: null
}
