import { Auth, type AuthConfig } from '@auth/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createFakeStore } from './__fixtures__/session-access'
import { createSessionCallback } from './session-access'
import { createSessionAccessCache } from './session-access-cache'

// The session callback inside the real Auth.js handler, over a made-up adapter.
const TOKEN = 'synthetic-session-token'
const COOKIE = 'authjs.session-token'
const DAY = 86_400_000

const user = {
	id: 'user-1',
	name: 'Learner',
	email: 'learner@example.test',
	image: null,
	role: 'user',
	emailVerified: null,
	fields: { internal: 'must-not-appear' },
}
const store = createFakeStore()
const cache = createSessionAccessCache({
	getStore: async () => store,
	ttlSeconds: 60,
})
// Auth.js refuses an adapter without these, though a session read uses none.
const unused = Object.fromEntries(
	[
		'createUser',
		'getUser',
		'getUserByEmail',
		'getUserByAccount',
		'updateUser',
		'linkAccount',
		'createSession',
	].map((method) => [method, vi.fn()]),
)
const adapter = {
	...unused,
	getSessionAndUser: vi.fn(),
	updateSession: vi.fn(async (session: object) => session),
	deleteSession: vi.fn(),
}
const signedOut = vi.fn()

const config = {
	secret: 'synthetic-secret',
	trustHost: true,
	basePath: '/api/auth',
	session: { strategy: 'database' },
	providers: [],
	adapter: adapter as never,
	logger: { error: () => {}, warn: () => {}, debug: () => {} },
	events: { signOut: signedOut },
	callbacks: {
		session: createSessionCallback({
			loadAccess: async () => ({
				roles: [],
				organizationRoles: [],
				memberships: [],
				discord: null,
			}),
			loadEntitlements: async () => [],
			getRequestedOrganizationId: async () => null,
			cache,
			onExpiredDiscordToken: async () => {},
		}) as never,
	},
} satisfies AuthConfig

const row = (expiresIn: number) => ({
	session: {
		sessionToken: TOKEN,
		userId: user.id,
		expires: new Date(Date.now() + expiresIn),
	},
	user,
})
const ask = (
	path: string,
	init: RequestInit = {},
	cookies = `${COOKIE}=${TOKEN}`,
) =>
	Auth(
		new Request(`http://localhost:3000/api/auth/${path}`, {
			...init,
			headers: { cookie: cookies, ...init.headers },
		}),
		config,
	)

beforeEach(() => {
	vi.clearAllMocks()
	adapter.deleteSession.mockResolvedValue(row(DAY).session)
})

describe('/api/auth/session', () => {
	it.each(['session', 'session?update'])(
		'answers %s without the token, which stays in the cookie',
		async (path) => {
			adapter.getSessionAndUser.mockResolvedValue(row(30 * DAY))
			const response = await ask(path)
			const text = await response.text()
			expect(JSON.parse(text)).toEqual({
				expires: expect.stringMatching(/^\d{4}-.*Z$/),
				user: {
					id: 'user-1',
					name: 'Learner',
					email: 'learner@example.test',
					image: null,
					role: 'user',
					roles: [],
					organizationRoles: [],
					entitlements: [],
				},
			})
			expect(text).not.toMatch(/must-not-appear|synthetic-session-token/)
			expect(response.headers.get('set-cookie')).toMatch(
				new RegExp(`${COOKIE}=${TOKEN};.*HttpOnly`),
			)
		},
	)

	it('still renews a session that is due', async () => {
		adapter.getSessionAndUser.mockResolvedValue(row(DAY))
		expect((await ask('session')).status).toBe(200)
		expect(adapter.updateSession).toHaveBeenCalledWith(
			expect.objectContaining({ sessionToken: TOKEN }),
		)
	})

	it('answers null when signed out', async () => {
		expect(await (await ask('session', {}, '')).json()).toBeNull()
		expect(adapter.getSessionAndUser).not.toHaveBeenCalled()
	})

	it('answers null for an expired session and removes it', async () => {
		adapter.getSessionAndUser.mockResolvedValue(row(-DAY))
		const response = await ask('session')
		expect(await response.json()).toBeNull()
		expect(adapter.deleteSession).toHaveBeenCalledWith(TOKEN)
		expect(response.headers.get('set-cookie')).toMatch(/Max-Age=0/)
	})

	it('still hands the token to sign-out on the server', async () => {
		const csrf = await ask('csrf', {}, '')
		const { csrfToken } = await csrf.json()
		const cookie = csrf.headers.get('set-cookie')!.split(';')[0]
		await ask(
			'signout',
			{
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({ csrfToken }),
			},
			`${COOKIE}=${TOKEN}; ${cookie}`,
		)
		expect(adapter.deleteSession).toHaveBeenCalledWith(TOKEN)
		expect(signedOut).toHaveBeenCalledWith({
			session: expect.objectContaining({ sessionToken: TOKEN }),
		})
	})
})
