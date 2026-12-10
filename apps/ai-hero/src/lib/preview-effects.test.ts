import { afterEach, expect, it, vi } from 'vitest'
import { previewDeploymentOrigin } from './preview-deployment.mjs'
import {
	requireLiveEffect,
	skipPreviewEffect,
	withoutPreviewWrites,
} from './preview-effects'

const effects = [
	'checkout',
	'Stripe webhook',
	'Kit',
	'Discord writes',
	'Slack posts',
	'Typesense writes',
	'Mux uploads',
	'Uploadthing uploads',
	'AWS bucket writes',
	'Inngest functions',
	'email',
] as const

afterEach(() => {
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
})

it.each(effects)(
	'skips %s only on preview, without logging payloads',
	async (effect) => {
		const log = vi.spyOn(console, 'info').mockImplementation(() => {})
		const live = vi.fn(
			async (_request: Request) => new Response(null, { status: 204 }),
		)
		const guarded = withoutPreviewWrites(effect, live)
		const request = new Request('https://preview.example.test/resource')

		vi.stubEnv('VERCEL_ENV', 'preview')
		expect(skipPreviewEffect(effect)).toBe(true)
		expect(() => requireLiveEffect(effect)).toThrow('Unavailable on preview')
		expect((await guarded(request)).status).toBe(404)
		expect(live).not.toHaveBeenCalled()
		expect(log.mock.calls).toEqual(
			Array.from({ length: 3 }, () => [`preview: skipped ${effect}`]),
		)
		log.mockClear()

		for (const deployment of ['production', 'development', undefined]) {
			vi.stubEnv('VERCEL_ENV', deployment ?? '')
			if (deployment === undefined) delete process.env.VERCEL_ENV
			expect(skipPreviewEffect(effect)).toBe(false)
			expect(() => requireLiveEffect(effect)).not.toThrow()
			expect((await guarded(request)).status).toBe(204)
		}
		expect(live.mock.calls).toEqual([[request], [request], [request]])
		expect(log).not.toHaveBeenCalled()
	},
)

it.each([
	undefined,
	'https://wrong.example.test',
	'preview.example.test/path',
	'user@preview.example.test',
])('fails closed with malformed or missing VERCEL_URL (%s)', (host) => {
	expect(() =>
		previewDeploymentOrigin({ VERCEL_ENV: 'preview', VERCEL_URL: host }),
	).toThrow('VERCEL_URL')
})
