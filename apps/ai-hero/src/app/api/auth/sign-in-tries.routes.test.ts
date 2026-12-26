import { NextRequest } from 'next/server'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	auth: vi.fn(async () =>
		Response.redirect('https://example.test/error?error=Verification', 302),
	),
	left: vi.fn(async () => true),
	refused: vi.fn(async () => {}),
}))
vi.mock('@/env.mjs', () => ({
	env: {
		NEXTAUTH_SECRET: 'test-only',
		NEXT_PUBLIC_URL: 'https://example.test',
	},
}))
vi.mock('@/server/auth', () => ({
	auth: vi.fn(),
	GET: mocks.auth,
	POST: mocks.auth,
}))
vi.mock('@/server/with-skill', () => ({ withSkill: <T>(run: T) => run }))
vi.mock('@/lib/sign-in-tries', () => ({
	signInTries: () => ({
		left: mocks.left,
		refused: mocks.refused,
		accepted: vi.fn(),
	}),
}))

const routes = {
	confirm: async (origin: string) => {
		const { POST } = await import('./magic-link/confirm/route')
		return POST(
			new NextRequest('https://example.test/api/auth/magic-link/confirm', {
				method: 'POST',
				headers: {
					origin,
					'content-type': 'application/x-www-form-urlencoded',
				},
				body: 'token=wrong&email=a%40example.test',
			}),
		)
	},
	callback: async (origin: string) => {
		const { POST } = await import('./[...nextauth]/route')
		return POST(
			new NextRequest(
				'https://example.test/api/auth/callback/postmark?token=wrong&email=a%40example.test',
				{ method: 'POST', headers: { origin } },
			),
		)
	},
}

it.each(['confirm', 'callback'] as const)(
	'the %s route counts wrong links and stops when none are left',
	async (route) => {
		vi.clearAllMocks()
		expect((await routes[route]('https://other.example')).status).toBe(403)
		expect(mocks.auth).not.toHaveBeenCalled()

		expect((await routes[route]('https://example.test')).status).toBe(302)
		expect(mocks.refused).toHaveBeenCalledOnce()

		mocks.left.mockResolvedValueOnce(false)
		expect((await routes[route]('https://example.test')).status).toBe(429)
		expect(mocks.auth).toHaveBeenCalledOnce()
	},
)
