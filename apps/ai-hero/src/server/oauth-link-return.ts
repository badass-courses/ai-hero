import { oauthLinkIntentCookieNames } from '@/lib/oauth-link-cookie'
import { oauthLinkResultPath } from '@/lib/oauth-link-result'

/**
 * Someone who presses Cancel at GitHub, or whose answer Auth.js can't use, is
 * sent to the login or error page before our sign-in callback runs. If they were
 * connecting GitHub from their profile, send them back there instead.
 */
export function returnFromGithubLink(
	request: Request,
	response: Response,
): Response {
	const { pathname, searchParams, origin } = new URL(request.url)
	const location = response.headers.get('location')
	if (!pathname.endsWith('/callback/github') || !location) return response

	const target = new URL(location, origin)
	if (
		target.origin !== origin ||
		!['/login', '/error'].includes(target.pathname) ||
		!target.searchParams.has('error')
	) {
		return response
	}

	const sent = (request.headers.get('cookie') ?? '')
		.split(';')
		.map((cookie) => cookie.trim().split('=')[0])
	const pending = oauthLinkIntentCookieNames.filter((name) =>
		sent.includes(name),
	)
	if (pending.length === 0) return response

	const headers = new Headers(response.headers)
	headers.set(
		'location',
		oauthLinkResultPath(
			'github',
			searchParams.get('error') === 'access_denied' ? 'cancelled' : 'denied',
		),
	)
	for (const name of pending) {
		headers.append(
			'set-cookie',
			`${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${name.startsWith('__Host-') ? '; Secure' : ''}`,
		)
	}
	return new Response(null, { status: response.status, headers })
}
