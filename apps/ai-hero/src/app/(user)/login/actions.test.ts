import { afterEach, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { cookie, handler } = vi.hoisted(() => ({
	cookie: vi.fn(),
	handler: vi.fn(),
}))
vi.mock('next/headers', () => ({
	headers: async () => new Headers({ cookie: cookie() }),
}))
vi.mock('@/server/auth', () => ({ GET: handler }))

import { readLoginCsrfToken } from './actions'

afterEach(() => {
	vi.unstubAllEnvs()
	vi.resetAllMocks()
})

it('uses the local Auth.js handler at the deployment origin and forwards the existing cookie', async () => {
	vi.stubEnv('VERCEL_ENV', 'preview')
	vi.stubEnv('VERCEL_URL', 'deployment.example.test')
	cookie.mockReturnValue('__Host-authjs.csrf-token=example%7Chash')
	handler.mockImplementation(async (request: NextRequest) => {
		expect(request.url).toBe('https://deployment.example.test/api/auth/csrf')
		expect(request.headers.get('cookie')).toBe(
			'__Host-authjs.csrf-token=example%7Chash',
		)
		return Response.json({ csrfToken: 'example' })
	})
	expect(await readLoginCsrfToken()).toBe('example')
	expect(handler).toHaveBeenCalledOnce()
})

it('leaves a replacement cookie to the browser instead of embedding a mismatched token', async () => {
	vi.stubEnv('VERCEL_ENV', 'preview')
	vi.stubEnv('VERCEL_URL', 'deployment.example.test')
	cookie.mockReturnValue('other=value')
	handler.mockResolvedValue(
		Response.json(
			{ csrfToken: 'new' },
			{
				headers: {
					'set-cookie':
						'__Host-authjs.csrf-token=new%7Chash; Path=/; HttpOnly; Secure',
				},
			},
		),
	)
	expect(await readLoginCsrfToken()).toBeUndefined()
})

it.each(['production', undefined])(
	'does not change the login flow for %s',
	async (deployment) => {
		vi.stubEnv('VERCEL_ENV', deployment ?? '')
		if (deployment === undefined) delete process.env.VERCEL_ENV
		expect(await readLoginCsrfToken()).toBeUndefined()
		expect(handler).not.toHaveBeenCalled()
	},
)
