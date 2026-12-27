/** Auth.js asks for `pkce` alone when a provider doesn't say. */
const CHECKS: ('pkce' | 'state')[] = ['pkce', 'state']

/** Linked people wait for this list too, so a slow GitHub must not hold them. */
const GITHUB_EMAILS_TIMEOUT_MS = 5_000

type GithubEmail = { email?: unknown; primary?: unknown; verified?: unknown }

/**
 * GitHub's profile does not say whether its address is verified, so ask for the
 * list that does. Uses the public address when there is one, else the primary.
 */
async function readGithubProfile({
	tokens,
}: {
	tokens: { access_token?: string }
}) {
	const read = (path: string, signal?: AbortSignal) =>
		fetch(`https://api.github.com/${path}`, {
			headers: {
				Authorization: `Bearer ${tokens.access_token}`,
				'User-Agent': 'authjs',
			},
			signal,
		})
	const profile = await (await read('user')).json()
	const response = await read(
		'user/emails?per_page=100',
		AbortSignal.timeout(GITHUB_EMAILS_TIMEOUT_MS),
	).catch(() => null)
	const listed: unknown = response?.ok
		? await response.json().catch(() => null)
		: null
	const emails: GithubEmail[] = Array.isArray(listed) ? listed : []
	const address = profile.email
		? emails.find(({ email }) => email === profile.email)
		: emails.find(({ primary }) => primary === true)
	return {
		...profile,
		email: profile.email || address?.email || null,
		email_verified: address?.verified === true,
		emails_unread: !Array.isArray(listed),
	}
}

export function getGithubProviderConfig({
	clientId,
	clientSecret,
}: {
	clientId: string
	clientSecret: string
}) {
	return {
		clientId,
		clientSecret,
		issuer: 'https://github.com/login/oauth',
		checks: [...CHECKS],
		// Safe only with the verified-address check in the sign-in callback.
		allowDangerousEmailAccountLinking: true,
		userinfo: {
			url: 'https://api.github.com/user',
			request: readGithubProfile,
		},
	}
}

export function getDiscordProviderConfig({
	clientId,
	clientSecret,
}: {
	clientId: string
	clientSecret: string
}) {
	return {
		clientId,
		clientSecret,
		// Discord may return an ID token even for OAuth. Auth.js validates its
		// issuer before our sign-in callback; its fallback is https://authjs.dev.
		issuer: 'https://discord.com',
		checks: [...CHECKS],
		// Safe only with the verified-address check in the sign-in callback.
		allowDangerousEmailAccountLinking: true,
		authorization:
			'https://discord.com/api/oauth2/authorize?scope=identify+email+guilds.join+guilds',
	}
}
