import { afterEach, expect, it, vi } from 'vitest'

const { createFunction, observe, hold } = vi.hoisted(() => ({
	createFunction: vi.fn(
		(_config: unknown, _triggers: unknown, handler: unknown) => handler,
	),
	observe: vi.fn(),
	hold: { get: vi.fn(), set: vi.fn() },
}))

vi.mock('@/inngest/inngest.server', () => ({ inngest: { createFunction } }))
vi.mock(
	'@/lib/subscriber-marketing/signup-confirmation-reconciler.server',
	() => ({}),
)
vi.mock(
	'@/lib/subscriber-marketing/drovr-signup-confirmation-metrics.server',
	() => ({
		observeDrovrSignupConfirmations: observe,
	}),
)
vi.mock('@/server/redis-client', () => ({ redis: hold }))

const { drovrSignupConfirmationMetrics } =
	await import('./drovr-signup-confirmation-metrics')

function run() {
	const handler = drovrSignupConfirmationMetrics as unknown as (
		context: unknown,
	) => Promise<unknown>
	return handler({
		event: { ts: Date.now(), data: { cron: '2,17,32,47 * * * *' } },
		step: { run: (_id: string, work: () => Promise<unknown>) => work() },
		logger: { info: vi.fn(), warn: vi.fn() },
	})
}

afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

it('only GETs list state with off-Kit off, and holds later polls until Retry-After', async () => {
	const now = Date.parse('2026-11-29T08:02:00Z')
	vi.spyOn(Date, 'now').mockReturnValue(now)
	vi.stubEnv('AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED', 'false')
	vi.stubEnv('DROVR_API_BASE_URL', 'https://drovr.example.test')
	vi.stubEnv('DROVR_API_KEY_ORG_AIHERO', 'tenant-test-key')
	const fetcher = vi.fn(
		async () =>
			new Response(null, { status: 429, headers: { 'Retry-After': '1200' } }),
	)
	vi.stubGlobal('fetch', fetcher)
	const retryAt = now + 1_200_000
	hold.get.mockResolvedValueOnce(null).mockResolvedValueOnce(retryAt)
	observe.mockImplementationOnce(async ({ read }) => read('contact-a'))

	await expect(run()).resolves.toEqual({ retryAt })
	expect(fetcher).toHaveBeenCalledWith(
		'https://drovr.example.test/contact-list-state?contactId=contact-a',
		expect.objectContaining({ method: 'GET' }),
	)
	expect(hold.set).toHaveBeenCalledWith(expect.any(String), retryAt, {
		px: 1_200_000,
	})
	await expect(run()).resolves.toEqual({ status: 'backoff', retryAt })
	expect(observe).toHaveBeenCalledTimes(1)
	expect(fetcher).toHaveBeenCalledTimes(1)
})
