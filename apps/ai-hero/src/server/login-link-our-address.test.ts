import { Auth, skipCSRFCheck } from '@auth/core'
import Postmark from '@auth/core/providers/postmark'
import { expect, it, vi } from 'vitest'

import { withLoginEmailGuard } from '@/lib/login-email'

const origin = 'https://app.example.test'

/** Posts straight to the address behind the login form, through Auth.js. */
async function askForLink(email: string, known = false) {
	const calls = {
		createUser: vi.fn(),
		createVerificationToken: vi.fn(),
		sendVerificationRequest: vi.fn(),
		error: vi.fn(),
	}
	const account = { id: 'user-1', email, emailVerified: null }
	const response = await Auth(
		new Request(`${origin}/api/auth/signin/postmark`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ email, callbackUrl: `${origin}/after` }),
		}),
		{
			adapter: {
				getUserByEmail: async () => (known ? account : null),
				getUserByAccount: async () => null,
				updateUser: async () => account,
				useVerificationToken: async () => null,
				createUser: calls.createUser,
				createVerificationToken: calls.createVerificationToken,
			} as never,
			basePath: '/api/auth',
			secret: 'test-secret',
			trustHost: true,
			skipCSRFCheck,
			pages: { signIn: '/login', error: '/error' },
			logger: { error: calls.error, warn: vi.fn(), debug: vi.fn() },
			providers: [
				Postmark({
					apiKey: 'test',
					from: 'support@example.test',
					sendVerificationRequest: calls.sendVerificationRequest,
				}),
			],
			callbacks: {
				signIn: withLoginEmailGuard<unknown>(() => true) as never,
			},
		},
	)
	return {
		location: response.headers.get('location')?.replace(origin, ''),
		calls,
	}
}

it.each([
	'someone@aihero.dev',
	' Someone@AIHERO.DEV ',
	'someone+list@aihero.dev',
	'someone@\uff41ihero.dev',
	'someone\uff20aihero.dev',
	'someone@aihero\u3002dev',
	'someone@aihero.dev\u200b',
	'someone@ai\u00adhero.dev',
	'someone@aihero.dev,example.test',
	'someone@aihero.dev.',
	'reader<someone@aihero.dev>',
])('makes no account and sends no mail for %j', async (email) => {
	// The same answer whether or not the address has an account.
	for (const known of [false, true]) {
		const { location, calls } = await askForLink(email, known)
		expect(location).toBe('/error?error=OurAddress')
		for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled()
	}
})

it('makes no account and sends no mail for a quoted name', async () => {
	const { location, calls } = await askForLink('"some one"@aihero.dev')
	expect(location).toBe('/error?error=Configuration')
	expect(calls.createUser).not.toHaveBeenCalled()
	expect(calls.createVerificationToken).not.toHaveBeenCalled()
	expect(calls.sendVerificationRequest).not.toHaveBeenCalled()
})

it.each([
	'reader@example.test',
	'someone@mail.aihero.dev',
	'someone@aihero.dev.example.com',
	'someone@notaihero.dev',
	'aihero.dev@example.test',
])('still sends a login link to %s', async (email) => {
	const { location, calls } = await askForLink(email)
	expect(location).toBe('/api/auth/verify-request?provider=postmark&type=email')
	expect(calls.sendVerificationRequest).toHaveBeenCalledWith(
		expect.objectContaining({ identifier: email }),
	)
	expect(calls.createVerificationToken).toHaveBeenCalledOnce()
})
