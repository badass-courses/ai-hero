import { expect, it, vi } from 'vitest'

import * as oidc from './.well-known/openid-configuration/route'
import * as authorize from './authorize/route'
import ConsentPage from './authorize/consent/page'
import * as decision from './authorize/decision/route'
import * as device from './device/code/route'
import * as register from './register/route'
import * as revoke from './revoke/route'
import * as token from './token/route'
import * as userinfo from './userinfo/route'

const mocks = vi.hoisted(() => ({ stage: vi.fn(), auth: vi.fn() }))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/lib/learner-agent/oauth/rate-limit', () => ({
	oauthRateLimit: vi.fn(),
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('@/lib/learner-agent/retirement.server', () => ({
	readLearnerAgentStage: mocks.stage,
}))
vi.mock('@/components/layout-client', () => ({ default: () => null }))
vi.mock('@coursebuilder/ui', () => ({ Button: () => null }))

it.each(['preview', 'production', undefined])(
	'guards every OAuth handler on %s',
	async (deployment) => {
		vi.stubEnv('VERCEL_ENV', deployment ?? '')
		if (deployment === undefined) delete process.env.VERCEL_ENV
		mocks.stage.mockReset().mockResolvedValue('retired')
		mocks.auth.mockReset()
		const preview = deployment === 'preview'
		const request = (path: string, method = 'GET') =>
			new Request(`https://deployment.example.test/oauth/${path}`, { method })
		try {
			const responses = [
				[await oidc.GET(), 200],
				[await authorize.GET(request('authorize')), 302],
				[await decision.POST(request('authorize/decision', 'POST')), 403],
				[await device.POST(request('device/code', 'POST')), 403],
				[await register.POST(request('register', 'POST')), 201],
				[await revoke.POST(request('revoke', 'POST')), 200],
				[await token.POST(request('token', 'POST')), 400],
				[await userinfo.GET(request('userinfo')), 401],
			] as const
			for (const [response, liveStatus] of responses) {
				expect(response.status).toBe(preview ? 404 : liveStatus)
				if (preview) expect(await response.text()).toBe('')
			}
			for (const route of [
				oidc,
				authorize,
				decision,
				device,
				register,
				revoke,
				token,
				userinfo,
			]) {
				const response = route.OPTIONS()
				expect(response.status).toBe(preview ? 404 : 204)
				if (!preview) {
					if (route === register || route === revoke || route === token) {
						expect(response.headers.get('access-control-allow-origin')).toBe(
							'*',
						)
					} else {
						expect(response.headers.get('allow')).toBe(
							'GET' in route ? 'GET, HEAD, OPTIONS' : 'OPTIONS, POST',
						)
					}
				}
			}
			const consent = ConsentPage({ searchParams: Promise.resolve({}) })
			if (preview)
				await expect(consent).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
			else await expect(consent).resolves.toBeTruthy()
			expect(mocks.auth).not.toHaveBeenCalled()
			expect(mocks.stage).toHaveBeenCalledTimes(preview ? 0 : 2)
		} finally {
			vi.unstubAllEnvs()
		}
	},
)
