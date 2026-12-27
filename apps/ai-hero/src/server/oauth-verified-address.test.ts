import { Auth, skipCSRFCheck, type AuthConfig } from '@auth/core'
import type { Adapter, AdapterUser } from '@auth/core/adapters'
import Discord from '@auth/core/providers/discord'
import GitHub from '@auth/core/providers/github'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { withLoginEmailGuard } from '@/lib/login-email'
import type { OAuthAddressProblem } from '@/lib/oauth-address-problem'

import {
	createOAuthContainmentAdapter,
	createOAuthContainmentSignInCallback,
	runWithOAuthContainmentRequest,
} from './oauth-link-containment'
import { returnFromGithubLink } from './oauth-link-return'
import {
	getDiscordProviderConfig,
	getGithubProviderConfig,
} from './oauth-provider-config'

const origin = 'https://app.example.com'
const address = 'learner@example.test'
const learner = {
	id: 'learner',
	email: address,
	emailVerified: null,
	roles: [],
	entitlements: [],
} as AdapterUser

type Provider = 'discord' | 'github'
type Emails = unknown[] | 'refused' | 'unreachable' | 'slow' | 'broken'

const accountId = { discord: 'discord-account', github: '4242' }

/** Signs in through the installed Auth.js, with this app's settings. */
async function signInWith(
	provider: Provider,
	{
		profile = {},
		emails = [],
		known = false,
		linked = false,
		connecting = false,
		signedOutMeanwhile = false,
		answer = 'code=code',
		sentState,
		outcome = { status: 'linked' },
		unlinkedMeanwhile = false,
	}: {
		profile?: Record<string, unknown>
		emails?: Emails
		/** An AI Hero account already has this address. */
		known?: boolean
		/** This provider account already belongs to the learner. */
		linked?: boolean
		/** The learner is signed in and asked to connect the provider. */
		connecting?: boolean
		/** The session ended while they were at the provider. */
		signedOutMeanwhile?: boolean
		/** What the provider sends back in the address. */
		answer?: string
		/** The state in that address, when it isn't the one we sent along. */
		sentState?: string
		/** What the stored request says when it is used. */
		outcome?:
			| { status: 'linked' }
			| { status: 'expired' }
			| { status: 'denied'; reasonClass?: 'cross-user-owned' | 'claim-lost' }
			| { status: 'broken' }
		/** The link is removed right after our check found it. */
		unlinkedMeanwhile?: boolean
	},
) {
	let owner = linked ? learner : null
	const session = {
		sessionToken: 'learner-session',
		userId: learner.id,
		expires: new Date(Date.now() + 60_000),
	}
	const jar = new Map<string, string>(
		connecting
			? [
					['__Host-aih-oauth-link-intent', 'link-intent'],
					['__Secure-authjs.session-token', session.sessionToken],
				]
			: [],
	)
	const cookieStore = {
		get: (name: string) => {
			const value = jar.get(name)
			return value ? { value } : undefined
		},
		delete: (cookie: string | { name: string }) =>
			jar.delete(typeof cookie === 'string' ? cookie : cookie.name),
	}
	const calls = {
		getUserByEmail: vi.fn(async () => (known ? learner : null)),
		createUser: vi.fn(async (user: AdapterUser) => ({
			...user,
			id: 'new-learner',
		})),
		updateUser: vi.fn(),
		linkAccount: vi.fn(),
		createSession: vi.fn(async (value) => value),
		createUserEvent: vi.fn(),
		linkAccountEvent: vi.fn(),
		signInEvent: vi.fn(),
	}
	const onAddressRefused = vi.fn()
	const authError = vi.fn()
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			switch (String(input instanceof Request ? input.url : input)) {
				case 'https://discord.com/api/oauth2/token':
				case 'https://github.com/login/oauth/access_token':
					return Response.json({ access_token: 'token', token_type: 'bearer' })
				case 'https://discord.com/api/users/@me':
					return Response.json({
						id: accountId.discord,
						username: 'learner',
						avatar: 'picture',
						discriminator: '0',
						...profile,
					})
				case 'https://api.github.com/user':
					return Response.json({
						id: Number(accountId.github),
						login: 'learner',
						...profile,
					})
				case 'https://api.github.com/user/emails?per_page=100':
					if (emails === 'unreachable') throw new TypeError('fetch failed')
					if (emails === 'broken') return new Response('<html>')
					if (emails === 'slow') {
						init?.signal?.throwIfAborted()
						return new Promise<Response>(() => {})
					}
					return emails === 'refused'
						? Response.json({ message: 'Not Found' }, { status: 404 })
						: Response.json(emails)
			}
			throw new Error(`Unexpected request: ${String(input)}`)
		}),
	)
	const credentials = { clientId: 'client', clientSecret: 'secret' }
	const config: AuthConfig = {
		adapter: createOAuthContainmentAdapter({
			getUser: vi.fn(async () => learner),
			getUserByAccount: vi.fn(async () => owner),
			getSessionAndUser: vi.fn(async () =>
				connecting && !signedOutMeanwhile ? { user: learner, session } : null,
			),
			updateSession: vi.fn(),
			deleteSession: vi.fn(),
			getUserByEmail: calls.getUserByEmail,
			createUser: calls.createUser,
			updateUser: calls.updateUser,
			linkAccount: calls.linkAccount,
			createSession: calls.createSession,
		} satisfies Adapter),
		basePath: '/api/auth',
		secret: 'test-secret',
		trustHost: true,
		skipCSRFCheck,
		pages: { signIn: '/login', error: '/error' },
		logger: { error: authError, warn: vi.fn(), debug: vi.fn() },
		providers: [
			Discord(getDiscordProviderConfig(credentials)),
			GitHub(getGithubProviderConfig(credentials)),
		],
		callbacks: {
			signIn: withLoginEmailGuard(
				createOAuthContainmentSignInCallback({
					getCookieStore: () => cookieStore,
					findAccountOwner: async () => {
						const found = owner
						if (unlinkedMeanwhile) owner = null
						return found
					},
					getAuthenticatedSession: async () =>
						connecting && !signedOutMeanwhile
							? { userId: learner.id, sessionToken: session.sessionToken }
							: null,
					consumeLinkIntent: async () => {
						if (outcome.status === 'broken') throw new Error('no database')
						if (outcome.status !== 'linked') return outcome
						owner = learner
						return {
							status: 'linked',
							targetUserId: learner.id,
							linkKind: 'created',
							flowId: 'flow',
						}
					},
					onAddressRefused,
				}),
			),
		},
		events: {
			createUser: calls.createUserEvent,
			linkAccount: calls.linkAccountEvent,
			signIn: calls.signInEvent,
		},
	}
	const visit = (request: Request) =>
		runWithOAuthContainmentRequest(request, async () =>
			returnFromGithubLink(request, await Auth(request, config)),
		)
	const start = await visit(
		new Request(`${origin}/api/auth/signin/${provider}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ callbackUrl: `${origin}/after` }),
		}),
	)
	for (const cookie of start.headers.getSetCookie()) {
		const [, name, value] = cookie.match(/^([^=]+)=([^;]*)/)!
		jar.set(name!, value!)
	}
	const provided = new URL(start.headers.get('location')!)
	const state = sentState ?? provided.searchParams.get('state')
	const response = await visit(
		new Request(
			`${origin}/api/auth/callback/${provider}?${answer}${provider === 'github' ? '&iss=https://github.com/login/oauth' : ''}${state ? `&state=${state}` : ''}`,
			{
				headers: {
					cookie: [...jar].map((pair) => pair.join('=')).join('; '),
				},
			},
		),
	)
	return {
		location: response.headers.get('location')?.replace(origin, ''),
		signedIn: response.headers
			.getSetCookie()
			.some((cookie) => /session-token=[^;]/.test(cookie)),
		/** The one-use request is gone from the browser. */
		forgotten:
			!jar.has('__Host-aih-oauth-link-intent') ||
			response.headers
				.getSetCookie()
				.some((cookie) =>
					cookie.startsWith(
						'__Host-aih-oauth-link-intent=; Path=/; Max-Age=0;',
					),
				),
		calls,
		asked: vi.mocked(fetch).mock.calls.length,
		onAddressRefused,
		authError,
	}
}

const github = (email: unknown, primary: unknown, verified: unknown) => ({
	email,
	primary,
	verified,
})

beforeEach(() => {
	vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
		expect(ms).toBe(5_000)
		return AbortSignal.abort(new DOMException('late', 'TimeoutError'))
	})
})
afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

type Case = [string, Provider, Record<string, unknown>, Emails]

const refused: [...Case, OAuthAddressProblem][] = [
	[
		'says no',
		'discord',
		{ email: address, verified: false },
		[],
		'UnverifiedEmail',
	],
	['says nothing', 'discord', { email: address }, [], 'UnverifiedEmail'],
	[
		'answers in text',
		'discord',
		{ email: address, verified: 'true' },
		[],
		'UnverifiedEmail',
	],
	[
		'answers with a number',
		'discord',
		{ email: address, verified: 1 },
		[],
		'UnverifiedEmail',
	],
	[
		'uses another field',
		'discord',
		{ email: address, email_verified: true },
		[],
		'UnverifiedEmail',
	],
	['has no address', 'discord', { email: null, verified: true }, [], 'NoEmail'],
	['leaves the address out', 'discord', { verified: true }, [], 'NoEmail'],
	[
		'has a blank address',
		'discord',
		{ email: ' ', verified: true },
		[],
		'NoEmail',
	],
	[
		'has an unverified main address',
		'github',
		{ email: null },
		[github(address, true, false)],
		'UnverifiedEmail',
	],
	[
		'has only a second verified address',
		'github',
		{ email: null },
		[github('other@example.test', true, false), github(address, false, true)],
		'UnverifiedEmail',
	],
	[
		'answers in text',
		'github',
		{ email: null },
		[github(address, true, 'true')],
		'UnverifiedEmail',
	],
	[
		'says nothing',
		'github',
		{ email: null },
		[{ email: address, primary: true }],
		'UnverifiedEmail',
	],
	[
		'has an unverified public address',
		'github',
		{ email: address },
		[github(address, true, false)],
		'UnverifiedEmail',
	],
	[
		'does not list the public address',
		'github',
		{ email: address },
		[github('other@example.test', true, true)],
		'UnverifiedEmail',
	],
	[
		'only claims it in the profile',
		'github',
		{ email: address, verified: true, email_verified: true },
		[],
		'UnverifiedEmail',
	],
	[
		'does not show its list',
		'github',
		{ email: address },
		'refused',
		'UncheckedEmail',
	],
	[
		'cannot be asked for its list',
		'github',
		{ email: address },
		'unreachable',
		'UncheckedEmail',
	],
	[
		'answers with something else',
		'github',
		{ email: null },
		'broken',
		'UncheckedEmail',
	],
	['never sends its list', 'github', { email: null }, 'slow', 'UncheckedEmail'],
	[
		'has no main address',
		'github',
		{ email: null },
		[github(address, false, true)],
		'NoEmail',
	],
	['has no address', 'github', { email: null }, [], 'NoEmail'],
]

const allowed: Case[] = [
	['a verified address', 'discord', { email: address, verified: true }, []],
	[
		'a verified main address',
		'github',
		{ email: null },
		[github('other@example.test', false, true), github(address, true, true)],
	],
	[
		'a verified public address',
		'github',
		{ email: address },
		[github('other@example.test', true, true), github(address, false, true)],
	],
]

describe('signing in with a provider for the first time', () => {
	it.each(refused)(
		'stops when it %s (%s)',
		async (_name, provider, profile, emails, error) => {
			const [known, unknown] = [
				await signInWith(provider, { profile, emails, known: true }),
				await signInWith(provider, { profile, emails, known: false }),
			]
			// The answer never tells whether that address has an account.
			for (const result of [known, unknown]) {
				expect(result.location).toBe(
					`/login?error=${error}&provider=${provider}`,
				)
				expect(result.signedIn).toBe(false)
				for (const call of Object.values(result.calls))
					expect(call).not.toHaveBeenCalled()
				expect(result.onAddressRefused.mock.calls).toEqual([
					[{ provider, problem: error }],
				])
				expect(result.authError).not.toHaveBeenCalled()
			}
		},
	)

	it.each(allowed)(
		'joins the account that has %s (%s)',
		async (_name, provider, profile, emails) => {
			const result = await signInWith(provider, {
				profile,
				emails,
				known: true,
			})
			expect(result).toMatchObject({ location: '/after', signedIn: true })
			expect(result.calls.getUserByEmail).toHaveBeenCalledWith(address)
			expect(result.calls.linkAccount).toHaveBeenCalledWith(
				expect.objectContaining({
					userId: learner.id,
					provider,
					providerAccountId: accountId[provider],
				}),
			)
			expect(result.calls.createUser).not.toHaveBeenCalled()
		},
	)

	it.each(allowed)(
		'makes a new account for %s (%s)',
		async (_name, provider, profile, emails) => {
			const result = await signInWith(provider, { profile, emails })
			expect(result).toMatchObject({ location: '/after', signedIn: true })
			expect(result.calls.createUser).toHaveBeenCalledWith(
				expect.objectContaining({ email: address }),
			)
		},
	)
})

describe('a provider account AI Hero already knows', () => {
	const profiles: Case[] = [
		[
			'an unverified address',
			'discord',
			{ email: 'new@example.test', verified: false },
			[],
		],
		['no address', 'discord', { email: null, verified: false }, []],
		[
			'an unverified address',
			'github',
			{ email: null },
			[github('new@example.test', true, false)],
		],
		['no list of addresses', 'github', { email: null }, 'refused'],
		['a list that never comes', 'github', { email: null }, 'slow'],
	]

	it.each(profiles)(
		'still signs in with %s (%s)',
		async (_name, provider, profile, emails) => {
			const result = await signInWith(provider, {
				profile,
				emails,
				linked: true,
			})
			expect(result).toMatchObject({ location: '/after', signedIn: true })
			expect(result.calls.createSession).toHaveBeenCalledWith(
				expect.objectContaining({ userId: learner.id }),
			)
			for (const call of [
				result.calls.getUserByEmail,
				result.calls.createUser,
				result.calls.updateUser,
				result.calls.linkAccount,
				result.onAddressRefused,
			])
				expect(call).not.toHaveBeenCalled()
		},
	)

	it.each(profiles)(
		'connects while signed in with %s (%s) and keeps the AI Hero address',
		async (_name, provider, profile, emails) => {
			const result = await signInWith(provider, {
				profile,
				emails,
				connecting: true,
			})
			expect(result.location).toBe('/after')
			expect(result.calls.signInEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					user: expect.objectContaining({ id: learner.id, email: address }),
				}),
			)
			for (const call of [
				result.calls.getUserByEmail,
				result.calls.createUser,
				result.calls.updateUser,
				result.onAddressRefused,
			])
				expect(call).not.toHaveBeenCalled()
		},
	)
})

it.each(['discord', 'github'] as const)(
	'stops when a %s link is removed in the middle of signing in',
	async (provider) => {
		for (const known of [true, false]) {
			const result = await signInWith(provider, {
				profile: { email: address, verified: false },
				emails: [github(address, true, false)],
				linked: true,
				unlinkedMeanwhile: true,
				known,
			})
			expect(result.signedIn).toBe(false)
			expect(result.location).toContain('/error')
			for (const call of Object.values(result.calls))
				expect(call).not.toHaveBeenCalled()
		}
	},
)

it('lets no other outside provider sign anyone in', async () => {
	const signIn = createOAuthContainmentSignInCallback({
		getCookieStore: () => ({ delete: vi.fn() }),
		findAccountOwner: vi.fn(),
	})
	const account = { provider: 'other', providerAccountId: 'account' }
	for (const type of ['oauth', 'oidc'])
		expect(
			await signIn({
				account: { ...account, type },
				profile: { email: address, verified: true, email_verified: true },
			}),
		).toBe(false)
	expect(await signIn({ account: { ...account, type: 'email' } })).toBe(true)
})

describe.each(['discord', 'github'] as const)(
	'an answer from %s that this browser did not ask for',
	(provider) => {
		it.each([
			['no state', ''],
			['another state', 'another'],
		])('is refused with %s', async (_name, sentState) => {
			for (const how of [
				{},
				{ known: true },
				{ linked: true },
				{ connecting: true },
			]) {
				const result = await signInWith(provider, {
					profile: { email: address, verified: true },
					emails: [github(address, true, true)],
					sentState,
					...how,
				})
				expect(result.location).toBe(
					provider === 'github' && 'connecting' in how
						? '/profile?github=denied'
						: '/error?error=Configuration',
				)
				expect(result.signedIn).toBe(false)
				expect(result.asked).toBe(0)
				for (const call of Object.values(result.calls))
					expect(call).not.toHaveBeenCalled()
			}
		})
	},
)

describe('connecting GitHub from the profile', () => {
	const profile = { email: 'other@example.test' }

	it.each([
		[
			'they press Cancel',
			{ answer: 'error=access_denied' },
			'/profile?github=cancelled',
		],
		[
			'GitHub answers with an error',
			{ answer: 'error=server_error' },
			'/profile?github=denied',
		],
		[
			'the account belongs to somebody else',
			{
				outcome: {
					status: 'denied',
					reasonClass: 'cross-user-owned',
				},
			},
			'/profile?github=account-conflict',
		],
		[
			'the request was used already',
			{ outcome: { status: 'denied' } },
			'/profile?github=denied',
		],
		[
			'it took too long',
			{ outcome: { status: 'expired' } },
			'/profile?github=expired',
		],
		[
			'saving fails',
			{ outcome: { status: 'broken' } },
			'/profile?github=denied',
		],
		[
			'the session ends on the way',
			{ signedOutMeanwhile: true },
			'/profile?github=denied',
		],
	] as const)(
		'comes back with nothing changed when %s',
		async (_name, how, location) => {
			const result = await signInWith('github', {
				profile,
				connecting: true,
				known: true,
				...how,
			})
			expect(result).toMatchObject({
				location,
				signedIn: false,
				forgotten: true,
			})
			for (const call of Object.values(result.calls))
				expect(call).not.toHaveBeenCalled()
		},
	)

	it('leaves a cancelled login, and Discord, on the login page', async () => {
		const answer = 'error=access_denied'
		for (const result of [
			await signInWith('github', { answer }),
			await signInWith('discord', { answer, connecting: true }),
		])
			expect(result.location).toBe('/login?error=OAuthCallbackError')
	})

	it('keeps the cookies Auth.js wanted to set', () => {
		const response = returnFromGithubLink(
			new Request(`${origin}/api/auth/callback/github?error=access_denied`, {
				headers: { cookie: '__Host-aih-oauth-link-intent=link-intent' },
			}),
			new Response(null, {
				status: 302,
				headers: {
					location: '/login?error=OAuthCallbackError',
					'set-cookie': 'state=; Max-Age=0',
				},
			}),
		)
		expect(response.headers.getSetCookie()).toEqual([
			'state=; Max-Age=0',
			expect.stringContaining('__Host-aih-oauth-link-intent=;'),
		])
	})

	it('touches no other redirect', () => {
		const cookie = '__Host-aih-oauth-link-intent=link-intent'
		const at = (path: string, headers = { cookie }) =>
			new Request(`${origin}${path}`, { headers })
		const to = (location: string) =>
			new Response(null, { status: 302, headers: { location } })
		for (const [request, response] of [
			[at('/api/auth/callback/github'), to('/profile')],
			[at('/api/auth/callback/github'), to('/login?callbackUrl=/profile')],
			[at('/api/auth/callback/github'), to('https://x.test/login?error=a')],
			[at('/api/auth/callback/email'), to('/error?error=Verification')],
			[at('/api/auth/callback/github'), new Response('page')],
			[
				at('/api/auth/callback/github', { cookie: `x${cookie}` }),
				to('/error?error=AccessDenied'),
			],
		] as const)
			expect(returnFromGithubLink(request, response)).toBe(response)
	})
})
