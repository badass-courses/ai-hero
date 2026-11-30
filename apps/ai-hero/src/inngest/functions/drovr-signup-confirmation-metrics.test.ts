import { afterEach, expect, it, vi } from 'vitest'

const { createFunction, observe, hold } = vi.hoisted(() => ({
	createFunction: vi.fn(
		(_config: unknown, _triggers: unknown, handler: unknown) => handler,
	),
	observe: vi.fn(),
	hold: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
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
		drovrConfirmationCursor: {
			safeParse: (data: unknown) =>
				data ? { success: true, data } : { success: false },
		},
	}),
)
vi.mock('@/server/redis-client', () => ({ redis: hold }))

const { drovrSignupConfirmationMetrics } =
	await import('./drovr-signup-confirmation-metrics')

function run(logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }) {
	const handler = drovrSignupConfirmationMetrics as unknown as (
		context: unknown,
	) => Promise<unknown>
	return handler({
		event: { ts: Date.now(), data: { cron: '2,17,32,47 * * * *' } },
		step: { run: (_id: string, work: () => Promise<unknown>) => work() },
		logger,
	})
}

afterEach(() => {
	vi.resetAllMocks()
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
	hold.get
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce(retryAt)
	observe.mockImplementationOnce(async ({ read }) => ({
		...(await read('contact-a')),
		cursor: null,
	}))

	await expect(run()).resolves.toEqual({ retryAt, cursor: null })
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

it.each([
	['Sun, 29 Nov 2026 08:22:00 GMT', 1_200_000],
	['Sun, 29 Nov 2026 08:01:00 GMT', 0],
	[null, 900_000],
])(
	'keeps the page cursor when 429 carries Retry-After %s',
	async (header, delay) => {
		const now = Date.parse('2026-11-29T08:02:00Z')
		vi.spyOn(Date, 'now').mockReturnValue(now)
		vi.stubEnv('DROVR_API_BASE_URL', 'https://drovr.example.test')
		vi.stubEnv('DROVR_API_KEY_ORG_AIHERO', 'tenant-test-key')
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(null, {
						status: 429,
						headers: header ? { 'Retry-After': header } : {},
					}),
			),
		)
		const cursor = {
			requestedAt: '2026-11-01T08:00:00.000Z',
			id: 'last-processed',
		}
		hold.get.mockResolvedValueOnce(null).mockResolvedValueOnce(cursor)
		observe.mockImplementationOnce(async (input) => {
			expect(input.cursor).toEqual(cursor)
			return { ...(await input.read('contact-a')), cursor }
		})
		await expect(run()).resolves.toEqual({ retryAt: now + delay, cursor })
		expect(hold.set).toHaveBeenCalledWith(
			expect.stringContaining(':recent'),
			cursor,
		)
		if (delay > 0)
			expect(hold.set).toHaveBeenCalledWith(
				expect.stringContaining(':retry-at'),
				now + delay,
				{ px: delay },
			)
		else expect(hold.set).toHaveBeenCalledTimes(1)
	},
)

it('logs a reason-coded configuration error without reading or writing', async () => {
	vi.stubEnv('DROVR_API_BASE_URL', '')
	vi.stubEnv('DROVR_SHADOW_INGEST_URL', '')
	vi.stubEnv('DROVR_API_KEY_ORG_AIHERO', '')
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	await run(logger)
	expect(logger.error).toHaveBeenCalledTimes(1)
	expect(logger.error).toHaveBeenCalledWith(
		'subscriber_funnel.drovr_signup_metrics_unconfigured',
		{ tier: 'recent', reason: 'missing-drovr-list-state-config' },
	)
	expect(observe).not.toHaveBeenCalled()
})
