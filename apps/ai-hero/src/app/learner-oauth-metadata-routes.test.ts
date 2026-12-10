import { expect, it, vi } from 'vitest'

import * as authorization from './.well-known/oauth-authorization-server/route'
import * as authorizationOAuth from './.well-known/oauth-authorization-server/oauth/route'
import * as resource from './.well-known/oauth-protected-resource/route'
import * as resourceMcp from './.well-known/oauth-protected-resource/mcp/route'

vi.mock('@/lib/learner-agent/identity', () => ({
	LEARNER_READ_SCOPE: 'learner:read',
	LEARNER_TOKEN_TTL_MS: 90 * 24 * 60 * 60 * 1000,
}))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://canonical.example.test' },
}))

it.each(['preview', 'production', undefined])(
	'serves learner discovery only outside preview (%s)',
	async (deployment) => {
		vi.stubEnv('VERCEL_ENV', deployment ?? '')
		if (deployment === undefined) delete process.env.VERCEL_ENV
		try {
			for (const route of [
				authorization,
				authorizationOAuth,
				resource,
				resourceMcp,
			]) {
				const get = route.GET()
				const options = route.OPTIONS()
				if (deployment === 'preview') {
					expect(get.status).toBe(404)
					expect(await get.text()).toBe('')
					expect(options.status).toBe(404)
				} else {
					expect(get.status).toBe(200)
					expect(get.headers.get('access-control-allow-origin')).toBe('*')
					const metadata = await get.json()
					const issuer = 'https://canonical.example.test/oauth'
					if (route === authorization || route === authorizationOAuth) {
						expect(metadata).toMatchObject({
							issuer,
							token_endpoint: `${issuer}/token`,
						})
					} else {
						expect(metadata).toMatchObject({
							resource: 'https://canonical.example.test/mcp',
							authorization_servers: [issuer],
						})
					}
					expect(options.status).toBe(204)
					expect(options.headers.get('access-control-allow-origin')).toBe('*')
				}
			}
		} finally {
			vi.unstubAllEnvs()
		}
	},
)
