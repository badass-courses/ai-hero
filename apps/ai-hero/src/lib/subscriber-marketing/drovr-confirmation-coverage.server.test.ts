import { afterEach, expect, it, vi } from 'vitest'

const end = new Date('2026-11-28T12:00:00Z')
const fallback = { coveredThrough: null, allProvisional: true, retryAt: null }

afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})

it('does not use Redis if coverage configuration is absent', async () => {
	for (const key of [
		'UPSTASH_REDIS_REST_URL',
		'UPSTASH_REDIS_REST_TOKEN',
		'KV_REST_API_URL',
		'KV_REST_API_TOKEN',
	])
		vi.stubEnv(key, '')
	const fetcher = vi.fn()
	vi.stubGlobal('fetch', fetcher)
	const { readConfirmationCoverage } =
		await import('./drovr-confirmation-coverage.server')
	expect(await readConfirmationCoverage(end)).toMatchObject(fallback)
	expect(fetcher).not.toHaveBeenCalled()
})

it('aborts a hung Redis read without retrying and returns provisional coverage', async () => {
	vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://coverage.example.test')
	vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'synthetic')
	let aborted = false
	const fetcher = vi.fn(
		async (_url, options: RequestInit) =>
			new Promise<Response>((_, reject) => {
				options.signal?.addEventListener(
					'abort',
					() => {
						aborted = true
						reject(options.signal?.reason)
					},
					{ once: true },
				)
			}),
	)
	vi.stubGlobal('fetch', fetcher)
	const { readConfirmationCoverage } =
		await import('./drovr-confirmation-coverage.server')

	expect(await readConfirmationCoverage(end)).toMatchObject(fallback)
	expect(aborted).toBe(true)
	expect(fetcher).toHaveBeenCalledOnce()
}, 2_500)
