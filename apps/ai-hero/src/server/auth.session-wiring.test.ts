import { expect, it, vi } from 'vitest'

// The real auth.ts, with its outside edges replaced. A leak or a missing
// callback in the wiring shows here, not only one inside createSessionCallback.
const TOKEN = 'madeup-session-token'
const captured = vi.hoisted(() => ({ session: null as unknown }))

vi.mock('next-auth', () => ({
	default: () => ({
		auth: async () => captured.session,
		signIn: vi.fn(),
		signOut: vi.fn(),
		handlers: { GET: vi.fn(), POST: vi.fn() },
	}),
}))
vi.mock('next/headers', () => ({
	cookies: async () => ({
		get: () => ({ value: TOKEN }),
		getAll: () => [],
		delete: vi.fn(),
	}),
	headers: async () => new Headers(),
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: new Proxy({}, { get: () => vi.fn() }),
	db: { query: {} },
}))
vi.mock('@/env.mjs', () => ({
	env: {
		GITHUB_CLIENT_ID: 'id',
		GITHUB_CLIENT_SECRET: 'secret',
		DISCORD_CLIENT_ID: 'id',
		DISCORD_CLIENT_SECRET: 'secret',
	},
}))
vi.mock('@/coursebuilder/email-provider', () => ({
	loginEmailProvider: { id: 'postmark', type: 'email' },
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: vi.fn() } }))
vi.mock('@/lib/team-manager-invitations', () => ({
	acceptBillingAdminInvitations: vi.fn(),
}))
vi.mock('@/server/personal-organizations', () => ({
	personalOrganizations: {},
}))
vi.mock('@/server/oauth-link-intent-drizzle', () => ({
	oauthLinkIntentService: {},
}))
vi.mock('@/server/oauth-link-observability', () => ({
	observeOAuthLinkCanary: vi.fn(),
}))
vi.mock('@/server/discord-session-refresh', () => ({
	handleExpiredDiscordToken: vi.fn(),
}))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	serializeError: (e: unknown) => e,
}))
vi.mock('@/server/auth-logger', () => ({ authLogger: {} }))
vi.mock('@/server/perf', () => ({
	measureIfSlow: ({ operation }: { operation: () => unknown }) => operation(),
}))
const cache = vi.hoisted(() => ({
	read: vi.fn(async () => ({
		status: 'hit',
		access: {
			roles: [],
			organizationRoles: [],
			memberships: [],
			discord: null,
		},
	})),
	write: vi.fn(),
	bustSessionToken: vi.fn(),
	bustUser: vi.fn(),
}))
vi.mock('@/server/session-access-runtime', () => ({
	sessionAccessCache: cache,
}))
vi.mock('@/server/organization-context', async (original) => ({
	...(await original<object>()),
	getCurrentOrganizationId: async () => null,
}))

const user = {
	id: 'u1',
	name: 'Learner',
	email: 'learner@example.com',
	image: 'https://example.com/me.png',
	role: 'user',
	emailVerified: new Date(0),
	fields: { secret: 'private' },
}

it('the session answer wired into Auth.js never holds the token', async () => {
	const { authOptions, getServerAuthSession } = await import('./auth')
	const answer = await authOptions.callbacks!.session!({
		session: {
			sessionToken: TOKEN,
			userId: 'u1',
			expires: new Date(1e12),
			user,
		},
		user,
	} as never)
	expect(JSON.stringify(answer)).not.toContain(TOKEN)
	expect(Object.keys(answer).sort()).toEqual(['expires', 'user'])
	expect(cache.read).toHaveBeenCalledWith(TOKEN, 'u1')

	captured.session = answer
	const { session } = await getServerAuthSession()
	expect(JSON.stringify(session)).not.toContain(TOKEN)
	expect(session?.user).toMatchObject({ id: 'u1', image: user.image })
})

it('Auth.js asks our guard before it sends a login link', async () => {
	const { authOptions } = await import('./auth')
	const ask = (email: string) =>
		authOptions.callbacks!.signIn!({
			user: { id: 'u1', email },
			account: {
				type: 'email',
				provider: 'postmark',
				providerAccountId: email,
			},
			email: { verificationRequest: true },
		} as never)
	expect(await ask('someone@aihero.dev')).toBe('/error?error=OurAddress')
	expect(await ask('learner@example.com')).toBe(true)
})

it('sign-out clears the cached access for that token', async () => {
	const { authOptions } = await import('./auth')
	await authOptions.events!.signOut!({
		session: { sessionToken: TOKEN },
	} as never)
	expect(cache.bustSessionToken).toHaveBeenCalledWith(TOKEN)
})

it('every outside login counts only in the browser that asked for it', async () => {
	const { authOptions } = await import('./auth')
	const outside = authOptions.providers
		.map((provider) => (typeof provider === 'function' ? provider() : provider))
		.filter(({ type }) => type === 'oauth' || type === 'oidc')
		// What we ask for wins over the provider's own settings, as in Auth.js.
		.map(({ id, options, ...own }) => ({
			id,
			checks: ({ ...own, ...options } as { checks?: string[] }).checks,
		}))
	expect(outside.map(({ id }) => id).sort()).toEqual(
		expect.arrayContaining(['discord', 'github']),
	)
	for (const { id, checks } of outside)
		expect(checks, `${id} needs checks: ['pkce', 'state']`).toEqual(
			expect.arrayContaining(['pkce', 'state']),
		)
})
