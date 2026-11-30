import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
	confirmationQuarterKey,
	DROVR_CONFIRMATION_BACKFILL_CURSOR,
	DROVR_CONFIRMATION_HOLD_KEY,
	DROVR_CONFIRMATION_RECENT_CURSOR,
	DROVR_CONFIRMATION_RECHECK_KEY,
	DROVR_CONFIRMATION_STREAK_KEY,
	QUARTER_MS,
} from '@/lib/subscriber-marketing/drovr-confirmation-poll-state'

const { createFunction, observe, redis } = vi.hoisted(() => ({
	createFunction: vi.fn(
		(_config: unknown, _triggers: unknown, handler: unknown) => handler,
	),
	observe: vi.fn(),
	redis: {
		get: vi.fn(),
		mget: vi.fn(),
		set: vi.fn(),
		del: vi.fn(),
		zrange: vi.fn(),
		zadd: vi.fn(),
		zrem: vi.fn(),
	},
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { createFunction } }))
vi.mock(
	'@/lib/subscriber-marketing/signup-confirmation-reconciler.server',
	() => ({}),
)
vi.mock(
	'@/lib/subscriber-marketing/drovr-signup-confirmation-metrics.server',
	async (original) => ({
		...(await original<object>()),
		observeDrovrSignupConfirmations: observe,
	}),
)
vi.mock('@/server/redis-client', () => ({ redis }))

const { drovrSignupConfirmationMetrics } =
	await import('./drovr-signup-confirmation-metrics')
const metricsTriggers = createFunction.mock.calls.find(
	([config]) =>
		(config as { id?: string }).id === 'drovr-signup-confirmation-metrics',
)?.[1]
const { drovrConfirmationCursor } =
	await import('@/lib/subscriber-marketing/drovr-signup-confirmation-metrics.server')
const data = new Map<string, unknown>()
let now: number
const receipt = (
	counts: Record<string, number> = {},
	refusal: { httpStatus?: number; retryAt?: number } | null = null,
	unavailableByReason = {},
) => ({
	refusal,
	cursor: null,
	counts: {
		selected: 0,
		read: 0,
		confirmed: 0,
		duplicates: 0,
		failed: 0,
		unavailable: 0,
		unavailableBeforeRead: 0,
		...counts,
	},
	unavailableByReason,
})
const run = (logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }) => {
	const handler = drovrSignupConfirmationMetrics as unknown as (
		context: unknown,
	) => Promise<unknown>
	return handler({
		step: { run: (_id: string, work: () => Promise<unknown>) => work() },
		logger,
	})
}
beforeEach(() => {
	now = Date.parse('2026-11-29T08:02:00Z')
	vi.spyOn(Date, 'now').mockImplementation(() => now)
	vi.stubEnv('AIH_DROVR_CONFIRMATION_METRICS_ENABLED', 'true')
	redis.zrange.mockResolvedValue([])
	vi.stubEnv('DROVR_API_BASE_URL', 'https://drovr.example.test')
	vi.stubEnv('DROVR_API_KEY_ORG_AIHERO', 'tenant-test-key')
	observe.mockResolvedValue(receipt())
	redis.get.mockImplementation(async (key) => data.get(key) ?? null)
	redis.mget.mockImplementation(async (...keys) =>
		keys.map((key) => data.get(key) ?? null),
	)
	redis.set.mockImplementation(async (key, value, options) => {
		if (options?.nx && data.has(key)) return null
		data.set(key, value)
		return 'OK'
	})
	redis.del.mockImplementation(async (key) => Number(data.delete(key)))
})
afterEach(() => {
	data.clear()
	vi.resetAllMocks()
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

it('defaults off before any provider or Redis activity', async () => {
	vi.stubEnv('AIH_DROVR_CONFIRMATION_METRICS_ENABLED', '')
	await expect(run()).resolves.toEqual({ status: 'disabled' })
	expect(redis.get).not.toHaveBeenCalled()
	expect(observe).not.toHaveBeenCalled()
})

it('alarms on every attempted poll from 3 onward, including missing identity with zero GETs', async () => {
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	observe.mockResolvedValue(
		receipt({ unavailable: 1, unavailableBeforeRead: 1 }, null, {
			'no-identity': 1,
		}),
	)
	for (let i = 0; i < 4; i++) {
		await run(logger)
		now += QUARTER_MS
	}
	expect(
		logger.error.mock.calls.map(
			([, summary]) => summary.consecutiveZeroEvidencePolls,
		),
	).toEqual([3, 4])
	expect(logger.warn).toHaveBeenCalledTimes(2)
})

it('persists a deduplicated 24-hour recheck, loads at most ten due, and removes on completion', async () => {
	const requestedAt = new Date(now - 20 * 60_000).toISOString()
	const id = 'synthetic-event'
	const dueAt = Date.parse(requestedAt) + 86_400_000
	const member = `${requestedAt}|${id}`
	observe.mockImplementationOnce(async ({ onUnconfirmed }) => {
		await onUnconfirmed({ requestedAt, id })
		return receipt({ read: 1 })
	})
	await run()
	expect(redis.zadd).toHaveBeenCalledWith(
		DROVR_CONFIRMATION_RECHECK_KEY,
		{ nx: true },
		{ score: dueAt, member },
	)
	await expect(redis.zrem).not.toHaveBeenCalled()
	now = dueAt + 60_000
	redis.zrange.mockResolvedValueOnce([member])
	observe.mockImplementationOnce(async ({ rechecks, maxReads }) => {
		expect(maxReads).toBe(40)
		expect(
			rechecks.map(({ position }: { position: unknown }) => position),
		).toEqual([{ requestedAt, id }])
		await rechecks[0].complete()
		return receipt({ read: 1 })
	})
	await run()
	expect(redis.zrange).toHaveBeenLastCalledWith(
		DROVR_CONFIRMATION_RECHECK_KEY,
		0,
		now,
		{ byScore: true, offset: 0, count: 10 },
	)
	expect(redis.zrem).toHaveBeenCalledWith(
		DROVR_CONFIRMATION_RECHECK_KEY,
		member,
	)
})

it('holds both lanes through a sustained outage and retries the saved cursor after each hold', async () => {
	const cursor = {
		sweep: {
			after: null,
			blocked: { id: 'ce-2', requestedAt: '2026-11-29T08:00:00.000Z' },
		},
	}
	for (const reason of ['transport', 'timeout', 'invalid-body']) {
		const prior = data.get(DROVR_CONFIRMATION_HOLD_KEY) as
			| { failures: number }
			| undefined
		observe.mockImplementationOnce(async (input) => {
			expect(input.cursor).toEqual(prior ? cursor : null)
			await input.onPage(cursor)
			return receipt({ read: 1, unavailable: 1 }, {}, { [reason]: 1 })
		})
		const failures = (prior?.failures ?? 0) + 1
		const retryAt = now + QUARTER_MS * 2 ** (failures - 1)
		await run()
		expect(data.get(DROVR_CONFIRMATION_HOLD_KEY)).toEqual({ retryAt, failures })
		await expect(run()).resolves.toEqual({ status: 'backoff', retryAt })
		now = retryAt
	}
	expect(observe).toHaveBeenCalledTimes(3)
})

it('uses one cron, with one wall-quarter claim and 50 combined reads', async () => {
	expect(metricsTriggers).toEqual([{ cron: '2,17,32,47 * * * *' }])
	const cursor = {
		sweep: { after: { id: 'ce-1', requestedAt: '2026-11-28T13:00:00.000Z' } },
	}
	observe.mockImplementation(async (input) => {
		if (input.tier === 'recent') await input.onPage(cursor)
		else expect(data.get(DROVR_CONFIRMATION_RECENT_CURSOR)).toEqual(cursor)
		return receipt({ read: input.maxReads, confirmed: 1 })
	})
	await expect(run()).resolves.toMatchObject({
		counts: { read: 50, confirmed: 2 },
	})
	expect(
		observe.mock.calls.map(([args]) => [
			args.tier,
			args.maxReads,
			args.deadline,
		]),
	).toEqual([
		['recent', 40, now + 90_000],
		['daily', 10, now + 90_000],
	])
	expect(redis.set).toHaveBeenCalledWith(confirmationQuarterKey(now), 1, {
		nx: true,
		px: 2 * QUARTER_MS,
	})
	await expect(run()).resolves.toEqual({ status: 'quarter-already-served' })
	expect(observe).toHaveBeenCalledTimes(2)
})

it('does not start backfill if the recent page exhausted the wall-clock budget', async () => {
	observe.mockImplementationOnce(async ({ deadline }) => {
		now = deadline
		return receipt({ read: 40 })
	})
	await run()
	expect(observe).toHaveBeenCalledTimes(1)
})

it.each([
	[429, 'Sun, 29 Nov 2026 08:22:00 GMT', 'rate-limited', 1_200_000],
	[429, 'Sun, 29 Nov 2026 08:01:00 GMT', 'rate-limited', 60_000],
	[429, '0', 'rate-limited', 60_000],
	[429, null, 'rate-limited', QUARTER_MS],
	[401, null, 'unauthorized', QUARTER_MS],
	[403, null, 'other-4xx', QUARTER_MS],
	[500, null, '5xx', QUARTER_MS],
] as const)(
	'stops both lanes globally on HTTP %s / Retry-After %s',
	async (status, header, reason, delay) => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(null, {
						status,
						headers: header ? { 'Retry-After': header } : {},
					}),
			),
		)
		const cursor = {
			sweep: {
				after: null,
				blocked: { id: 'ce-2', requestedAt: '2026-11-29T08:00:00.000Z' },
			},
		}
		observe.mockImplementationOnce(async ({ read, onPage }) => {
			const outcome = await read('contact-a')
			expect(outcome).toMatchObject({ unavailable: reason, httpStatus: status })
			await onPage(cursor)
			return receipt(
				{ read: 1, unavailable: 1 },
				{ httpStatus: outcome.httpStatus, retryAt: outcome.retryAt },
				{ [reason]: 1 },
			)
		})
		const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
		await expect(run(logger)).resolves.toMatchObject({
			counts: { read: 1, confirmed: 0 },
			unavailableByReason: { [reason]: 1 },
			consecutiveZeroEvidencePolls: 1,
		})
		expect(data.get(DROVR_CONFIRMATION_HOLD_KEY)).toEqual({
			retryAt: now + delay,
			failures: 1,
		})
		expect(data.get(DROVR_CONFIRMATION_RECENT_CURSOR)).toEqual(cursor)
		await expect(run()).resolves.toEqual({
			status: 'backoff',
			retryAt: now + delay,
		})
		expect(observe).toHaveBeenCalledTimes(1)
		expect(globalThis.fetch).toHaveBeenCalledWith(
			'https://drovr.example.test/contact-list-state?contactId=contact-a',
			expect.objectContaining({ method: 'GET' }),
		)
		expect(logger.error).not.toHaveBeenCalled()
	},
)

it('increases the shared hold after a second HTTP failure without a provider deadline', async () => {
	data.set(DROVR_CONFIRMATION_HOLD_KEY, { retryAt: now - 1, failures: 1 })
	observe.mockResolvedValueOnce(
		receipt({ read: 1, unavailable: 1 }, { httpStatus: 503 }),
	)
	await run()
	expect(data.get(DROVR_CONFIRMATION_HOLD_KEY)).toEqual({
		retryAt: now + 2 * QUARTER_MS,
		failures: 2,
	})
})

it('alarms on the third consecutive read-bearing zero-evidence poll even with no unavailable reads', async () => {
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	observe.mockResolvedValue(receipt({ read: 1 }))
	for (let i = 0; i < 3; i++) {
		await run(logger)
		now += QUARTER_MS
	}
	expect(logger.warn).toHaveBeenCalledTimes(2)
	expect(logger.error.mock.calls).toEqual([
		[
			'subscriber_funnel.drovr_signup_metrics_zero_evidence',
			expect.objectContaining({
				consecutiveZeroEvidencePolls: 3,
				counts: expect.objectContaining({ read: 2, unavailable: 0 }),
			}),
		],
	])
	observe.mockResolvedValue(receipt({ read: 1, duplicates: 1 }))
	await run(logger)
	expect(data.get(DROVR_CONFIRMATION_STREAK_KEY)).toBe(0)
})

it('round-trips cursor and backoff with the production Redis.fromEnv client defaults', async () => {
	vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example.test')
	vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'synthetic')
	const wire = new Map<string, string>()
	const requests: unknown[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url, init) => {
			const commands = JSON.parse(String(init.body))
			const batched = String(url).endsWith('/pipeline')
			expect(new Headers(init.headers).get('Upstash-Encoding')).toBe('base64')
			const encode = (value: string | null) =>
				value === null ? null : Buffer.from(value).toString('base64')
			const command = ([op, key, value, ...rest]: [
				string,
				string,
				string,
				...unknown[],
			]) => {
				requests.push([op, key, ...rest])
				if (op === 'set') {
					wire.set(key, value)
					return { result: encode('OK') }
				}
				return { result: encode(wire.get(key) ?? null) }
			}
			return Response.json(batched ? commands.map(command) : command(commands))
		}),
	)
	const { redis: client } = await vi.importActual<
		typeof import('@/server/redis-client')
	>('@/server/redis-client')
	const cursor = {
		sweep: { after: { id: 'ce-1', requestedAt: '2026-11-29T08:00:00.000Z' } },
		head: { after: null },
	}
	const hold = { retryAt: now + 60_000, failures: 1 }
	await Promise.all([
		client.set(DROVR_CONFIRMATION_BACKFILL_CURSOR, cursor),
		client.set(DROVR_CONFIRMATION_HOLD_KEY, hold, { px: 60_000 }),
	])
	expect(
		drovrConfirmationCursor.parse(
			await client.get(DROVR_CONFIRMATION_BACKFILL_CURSOR),
		),
	).toEqual(cursor)
	expect(await client.get(DROVR_CONFIRMATION_HOLD_KEY)).toEqual(hold)
	expect(requests).toContainEqual([
		'set',
		DROVR_CONFIRMATION_HOLD_KEY,
		'px',
		60_000,
	])
})

it('logs missing config before any work', async () => {
	vi.stubEnv('DROVR_API_BASE_URL', '')
	vi.stubEnv('DROVR_SHADOW_INGEST_URL', '')
	vi.stubEnv('DROVR_API_KEY_ORG_AIHERO', '')
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	await run(logger)
	expect(logger.error.mock.calls).toEqual([
		[
			'subscriber_funnel.drovr_signup_metrics_unconfigured',
			{ reason: 'missing-drovr-list-state-config' },
		],
	])
	expect(observe).not.toHaveBeenCalled()
})
