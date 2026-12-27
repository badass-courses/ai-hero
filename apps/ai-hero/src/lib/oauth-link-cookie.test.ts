import { ResponseCookies } from 'next/dist/compiled/@edge-runtime/cookies'
import { expect, it } from 'vitest'

import {
	clearOAuthLinkIntentCookies,
	writeOAuthLinkIntentCookie,
} from './oauth-link-cookie'

it('removes the request in a way browsers accept', () => {
	const headers = new Headers()
	clearOAuthLinkIntentCookies(new ResponseCookies(headers))
	const sent = headers.getSetCookie()
	expect(sent).toHaveLength(2)
	for (const cookie of sent)
		expect(cookie).toMatch(
			/oauth-link-intent=; Path=\/; Expires=Thu, 01 Jan 1970/,
		)
	// Without Secure a browser keeps a cookie with this kind of name.
	expect(sent.find((cookie) => cookie.startsWith('__Host-'))).toMatch(
		/; Secure$/,
	)
})

it('keeps the request in the browser for ten minutes after it ends', () => {
	const headers = new Headers()
	writeOAuthLinkIntentCookie(new ResponseCookies(headers), {
		rawToken: 'request',
		expiresAt: new Date('2027-01-01T12:10:00.000Z'),
	})
	expect(headers.getSetCookie()).toEqual([
		expect.stringMatching(
			/oauth-link-intent=request; Path=\/; Expires=Fri, 01 Jan 2027 12:20:00 GMT; /,
		),
	])
})
