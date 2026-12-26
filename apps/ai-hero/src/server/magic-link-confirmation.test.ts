import { describe, expect, it, vi } from 'vitest'

import {
	MAGIC_LINK_COOKIE_NAME,
	createMagicLinkConfirmHandler,
	createMagicLinkGetHandler,
	readMagicLinkCookie,
} from './magic-link-confirmation'
import { callbackPath } from './magic-link-fragment'

const secret = 'confirmation-cookie-secret'
const now = 1_787_465_000_000

function magicLinkRequest(method = 'GET') {
	return new Request(
		'https://www.aihero.dev/api/auth/callback/postmark?callbackUrl=https%3A%2F%2Fwww.aihero.dev%2Fwelcome&token=one-time-token&email=learner%40example.com',
		{ method },
	)
}

function cookieValue(response: Response) {
	const setCookie = response.headers.get('set-cookie')
	expect(setCookie).toBeTruthy()
	const pair = setCookie!.split(';', 1)[0]!
	const separator = pair.indexOf('=')
	expect(pair.slice(0, separator)).toBe(MAGIC_LINK_COOKIE_NAME)
	return decodeURIComponent(pair.slice(separator + 1))
}

describe('magic-link confirmation boundary', () => {
	it('moves a callback GET into a signed HttpOnly cookie and query-free URL', async () => {
		const authHandler = vi.fn(async () => new Response(null, { status: 204 }))
		const handler = createMagicLinkGetHandler(authHandler, { secret, now })

		const response = await handler(magicLinkRequest())
		const location = response.headers.get('location')
		const setCookie = response.headers.get('set-cookie')!

		expect(response.status).toBe(307)
		expect(response.headers.get('referrer-policy')).toBe('no-referrer')
		expect(response.headers.get('cache-control')).toBe('no-store')
		// A path, never an absolute URL: behind a proxy the request's own URL
		// names the server's host, not the one the browser is on.
		expect(location).toBe('/login/verify')
		expect(setCookie).toContain('Max-Age=300')
		expect(setCookie).toContain('Path=/')
		expect(setCookie).toContain('HttpOnly')
		expect(setCookie).toContain('Secure')
		expect(setCookie).toContain('SameSite=Lax')
		expect(setCookie).not.toContain('one-time-token')
		expect(setCookie).not.toContain('learner@example.com')
		const value = cookieValue(response)
		expect(readMagicLinkCookie(value, secret, now)).toEqual({
			callbackUrl: 'https://www.aihero.dev/welcome',
			email: 'learner@example.com',
			token: 'one-time-token',
		})
		const tampered = `${value[0] === 'A' ? 'B' : 'A'}${value.slice(1)}`
		expect(readMagicLinkCookie(tampered, secret, now)).toBeNull()
		expect(authHandler).not.toHaveBeenCalled()
	})

	it('rejects non-canonical signature-only tampering', async () => {
		const response = await createMagicLinkGetHandler(vi.fn(), {
			secret,
			now,
		})(magicLinkRequest())
		const value = cookieValue(response)
		const separator = value.lastIndexOf('.')
		const payload = value.slice(0, separator)
		const signature = value.slice(separator + 1)
		const alphabet =
			'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
		const lastIndex = alphabet.indexOf(signature.at(-1)!)
		const alternateLastCharacter = alphabet[(lastIndex & ~3) | 1]

		expect(
			readMagicLinkCookie(`${payload}.${signature}!`, secret, now),
		).toBeNull()
		expect(
			readMagicLinkCookie(
				`${payload}.${signature.slice(0, -1)}${alternateLastCharacter}`,
				secret,
				now,
			),
		).toBeNull()
	})

	it('answers a scanner HEAD without touching Auth.js or setting a cookie', async () => {
		const authHandler = vi.fn(async () => new Response(null, { status: 500 }))
		const handler = createMagicLinkGetHandler(authHandler, { secret, now })

		const response = await handler(magicLinkRequest('HEAD'))

		expect(response.status).toBe(204)
		expect(response.headers.has('set-cookie')).toBe(false)
		expect(authHandler).not.toHaveBeenCalled()
	})

	it('delegates unrelated Auth.js GET requests', async () => {
		const authResponse = new Response(null, { status: 204 })
		const authHandler = vi.fn(async () => authResponse)
		const handler = createMagicLinkGetHandler(authHandler, { secret, now })
		const request = new Request('https://www.aihero.dev/api/auth/session')

		await expect(handler(request)).resolves.toBe(authResponse)
		expect(authHandler).toHaveBeenCalledWith(request)
	})

	it('consumes the cookie once and forwards a server-side Auth.js POST', async () => {
		const getHandler = createMagicLinkGetHandler(vi.fn(), { secret, now })
		const initialResponse = await getHandler(magicLinkRequest())
		const value = cookieValue(initialResponse)
		const authHandler = vi.fn(async (_request: Request) =>
			Response.redirect('https://www.aihero.dev/welcome', 302),
		)
		const confirmHandler = createMagicLinkConfirmHandler(authHandler, {
			secret,
			now,
		})

		const response = await confirmHandler(
			new Request('https://www.aihero.dev/api/auth/magic-link/confirm', {
				method: 'POST',
				headers: { cookie: `${MAGIC_LINK_COOKIE_NAME}=${value}` },
			}),
		)
		const forwarded = authHandler.mock.calls[0]![0]

		expect(forwarded.method).toBe('POST')
		expect(new URL(forwarded.url).pathname).toBe(
			'/api/auth/callback/postmark',
		)
		expect(new URL(forwarded.url).searchParams.get('token')).toBe(
			'one-time-token',
		)
		expect(new URL(forwarded.url).searchParams.get('email')).toBe(
			'learner@example.com',
		)
		expect(response.status).toBe(302)
		expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
	})

	it.each(['missing', 'expired'] as const)(
		'fails safe and clears a %s cookie',
		async (cookieState) => {
			const initialResponse = await createMagicLinkGetHandler(vi.fn(), {
				secret,
				now,
			})(magicLinkRequest())
			const authHandler = vi.fn(async () =>
				new Response(null, { status: 500 }),
			)
			const confirmHandler = createMagicLinkConfirmHandler(authHandler, {
				secret,
				now: now + 301_000,
			})
			const headers =
				cookieState === 'expired'
					? {
							cookie: `${MAGIC_LINK_COOKIE_NAME}=${cookieValue(initialResponse)}`,
						}
					: undefined

			const response = await confirmHandler(
				new Request('https://www.aihero.dev/api/auth/magic-link/confirm', {
					method: 'POST',
					headers,
				}),
			)

			expect(response.status).toBe(303)
			expect(response.headers.get('location')).toBe('/login/verify')
			expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
			expect(authHandler).not.toHaveBeenCalled()
		},
	)
})

describe('a spent acceptance link', () => {
	const siteUrl = 'https://www.aihero.dev'
	const spent = (callbackUrl: string) => async () => {
		const get = createMagicLinkGetHandler(vi.fn(), { secret, now })
		const value = cookieValue(
			await get(
				new Request(
					`https://www.aihero.dev/api/auth/callback/postmark?callbackUrl=${encodeURIComponent(callbackUrl)}&token=t&email=learner%40example.com`,
				),
			),
		)
		return value
	}
	const confirm = async (callbackUrl: string, error: string) => {
		const value = await spent(callbackUrl)()
		const handler = createMagicLinkConfirmHandler(
			async () => Response.redirect(`https://www.aihero.dev/error?error=${error}`, 302),
			{ secret, now, siteUrl },
		)
		return handler(
			new Request('https://www.aihero.dev/api/auth/magic-link/confirm', {
				method: 'POST',
				headers: { cookie: `${MAGIC_LINK_COOKIE_NAME}=${value}` },
			}),
		)
	}

	it.each(['Verification', 'Configuration'])(
		'goes to the transfer page on %s, not an expiry error',
		async (error) => {
			const response = await confirm(`${siteUrl}/transfer/abc123`, error)
			expect(response.status).toBe(303)
			expect(response.headers.get('location')).toBe('/transfer/abc123?link=used')
		},
	)

	it.each([
		['https://www.aihero.dev/', 'https://www.aihero.dev/transfer/abc123', true],
		['https://www.aihero.dev', 'https://www.aihero.dev/transfer/abc123', true],
		// www vs apex is a different origin: never followed.
		['https://www.aihero.dev', 'https://aihero.dev/transfer/abc123', false],
		['https://aihero.dev', 'https://www.aihero.dev/transfer/abc123', false],
	])('siteUrl %s with callback %s -> follows: %s', async (site, cb, follows) => {
		const value = await spent(cb)()
		const handler = createMagicLinkConfirmHandler(
			async () =>
				Response.redirect('https://www.aihero.dev/error?error=Verification', 302),
			{ secret, now, siteUrl: site },
		)
		const response = await handler(
			new Request('https://www.aihero.dev/api/auth/magic-link/confirm', {
				method: 'POST',
				headers: { cookie: `${MAGIC_LINK_COOKIE_NAME}=${value}` },
			}),
		)
		expect(response.headers.get('location')).toBe(
			follows ? '/transfer/abc123?link=used' : 'https://www.aihero.dev/error?error=Verification',
		)
	})

	it('leaves other callbacks and other errors alone', async () => {
		for (const [cb, err] of [
			[`${siteUrl}/welcome`, 'Verification'],
			[`${siteUrl}/transfer/abc123`, 'AccessDenied'],
			[`${siteUrl}/transfer/abc123/extra`, 'Verification'],
			['https://evil.example/transfer/abc123', 'Verification'],
		] as const) {
			const response = await confirm(cb, err)
			expect(response.headers.get('location')).toContain('/error?error=')
		}
	})
})

describe('a sign-in link for the account already signed in', () => {
	const siteUrl = 'https://www.aihero.dev'
	const transferLink = () =>
		new Request(
			'https://www.aihero.dev/api/auth/callback/postmark?callbackUrl=https%3A%2F%2Fwww.aihero.dev%2Ftransfer%2Fput_1&token=used-token&email=Learner%40Example.com',
		)

	it('goes straight to where it points, without spending the token', async () => {
		const authHandler = vi.fn(async () => new Response(null, { status: 204 }))
		const handler = createMagicLinkGetHandler(authHandler, {
			secret,
			now,
			siteUrl,
			signedInEmail: async () => 'learner@example.com',
		})

		const response = await handler(transferLink())

		expect(response.status).toBe(303)
		expect(response.headers.get('location')).toBe('/transfer/put_1')
		expect(response.headers.get('cache-control')).toBe('no-store')
		expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
		expect(response.headers.get('set-cookie')).not.toContain('used-token')
		expect(authHandler).not.toHaveBeenCalled()
	})

	it.each([['someone@else.example'], [null]])(
		'asks to confirm as usual when signed in as %s',
		async (signedIn) => {
			const handler = createMagicLinkGetHandler(
				vi.fn(async () => new Response(null, { status: 204 })),
				{ secret, now, siteUrl, signedInEmail: async () => signedIn },
			)

			const response = await handler(transferLink())

			expect(response.status).toBe(307)
			expect(response.headers.get('location')).toBe('/login/verify')
		},
	)

	it('reads the session only for a sign-in link', async () => {
		const signedInEmail = vi.fn(async () => 'learner@example.com')
		const handler = createMagicLinkGetHandler(
			vi.fn(async () => new Response(null, { status: 204 })),
			{ secret, now, siteUrl, signedInEmail },
		)

		await handler(new Request('https://www.aihero.dev/api/auth/session'))

		expect(signedInEmail).not.toHaveBeenCalled()
	})
})

describe('callbackPath', () => {
	it.each([
		['/transfer/put_1?from=email#accept', '/transfer/put_1?from=email#accept'],
		['https://www.aihero.dev/welcome', '/welcome'],
		['https://www.aihero.dev//evil.example', '/evil.example'],
		['https://evil.example/welcome', '/'],
		['//evil.example/welcome', '/'],
		['/\\evil.example', '/'],
		['/\t/evil.example', '/'],
		['javascript:alert(1)', '/'],
		[null, '/'],
	])('sends %j to %j', (input, expected) => {
		expect(callbackPath(input, 'https://www.aihero.dev')).toBe(expected)
	})
})
