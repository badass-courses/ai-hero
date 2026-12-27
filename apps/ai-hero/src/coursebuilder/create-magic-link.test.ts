import { createHash } from 'node:crypto'
import {
	callbackPath,
	readMagicLinkFragment,
} from '@/server/magic-link-fragment'
import { expect, it, vi } from 'vitest'

import { CourseBuilder } from '@coursebuilder/server'

const site = 'https://aihero.example.test'
const email = 'sam+one@example.test'

const createVerificationToken = vi.fn()

function ask(headers: Record<string, string>) {
	vi.stubEnv('SKILL_SECRET', 'fixture-skill')
	return CourseBuilder(
		new Request(`${site}/api/coursebuilder/create-magic-link`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify({ email, expiresIn: 300 }),
		}),
		{
			baseUrl: site,
			basePath: '/api/coursebuilder',
			adapter: { createVerificationToken },
			providers: [{ id: 'postmark', type: 'email', options: {} }],
			authConfig: { secret: 'fixture-auth', providers: [] },
			callbacks: { session: async (all: object) => all },
			getCurrentUser: async () => null,
			inngest: {},
		} as never,
	)
}

it('answers with a link that keeps the token and the address off the server', async () => {
	const response = await ask({ 'x-skill-secret': 'fixture-skill' })
	expect(response.status).toBe(200)
	const answer = (await response.json()) as { url: string }
	expect(Object.keys(answer)).toEqual(['url'])

	const [seen, hidden] = answer.url.split('#')
	expect(seen).toBe(`${site}/login/verify`)
	const link = readMagicLinkFragment(hidden!)
	expect(link).toEqual({
		token: expect.stringMatching(/.{16,}/),
		email,
		callbackUrl: site,
	})
	expect(callbackPath(link!.callbackUrl, site)).toBe('/')

	// The stored row is the one sign-in looks up for that token.
	const { identifier, token, expires } =
		createVerificationToken.mock.calls[0]![0]
	expect(identifier).toBe(email)
	expect(token).toBe(
		createHash('sha256').update(`${link!.token}fixture-auth`).digest('hex'),
	)
	expect(expires.getTime()).toBeLessThanOrEqual(Date.now() + 300_000)
})

it('makes no link without the shared secret', async () => {
	createVerificationToken.mockClear()
	expect((await ask({})).status).toBe(401)
	expect(createVerificationToken).not.toHaveBeenCalled()
})
