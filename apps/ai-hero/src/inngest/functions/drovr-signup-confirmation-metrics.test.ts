import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
	confirmationHold,
	confirmationQuarterKey,
	confirmationTerminalBefore,
	DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY,
	DROVR_CONFIRMATION_COVERAGE_KEY,
	DROVR_CONFIRMATION_BACKFILL_CURSOR,
	DROVR_CONFIRMATION_HOLD_KEY,
	DROVR_CONFIRMATION_RECENT_CURSOR,
	DROVR_CONFIRMATION_RECHECK_KEY,
	DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY,
	DROVR_CONFIRMATION_REFUSAL_SAMPLE_TTL_MS,
	DROVR_CONFIRMATION_STREAK_KEY,
	QUARTER_MS,
} from '@/lib/subscriber-marketing/drovr-confirmation-poll-state'

const { createFunction, observe, redis, execTransaction } = vi.hoisted(() => ({
	createFunction: vi.fn(
		(_config: unknown, _triggers: unknown, handler: unknown) => handler,
	),
	observe: vi.fn(),
	execTransaction: vi.fn(),
	redis: {
		get: vi.fn(),
		mget: vi.fn(),
		set: vi.fn(),
		del: vi.fn(),
		eval: vi.fn(),
		zadd: vi.fn(),
		zrem: vi.fn(),
		multi: vi.fn(),
	},
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { createFunction } }))
vi.mock(
	'@/lib/subscriber-marketing/signup-confirmation-reconciler.server',
	() => ({
		SKILLS_CONFIRMATION_RECONCILIATION_START: '2026-09-25T00:00:00.000Z',
	}),
)
vi.mock(
	'@/lib/subscriber-marketing/drovr-signup-confirmation-metrics.server',
	async (original) => ({
		...(await original<object>()),
		observeDrovrSignupConfirmations: observe,
	}),
)
vi.mock('@/lib/subscriber-marketing/drovr-confirmation-redis.server', () => ({
	getConfirmationRedis: () => redis,
}))

const { drovrSignupConfirmationMetrics } =
	await import('./drovr-signup-confirmation-metrics')
const metricsRegistration = createFunction.mock.calls.find(
	([config]) =>
		(config as { id?: string }).id === 'drovr-signup-confirmation-metrics',
)
const metricsTriggers = metricsRegistration?.[1]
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
		confirmedProviderDated: 0,
		confirmedProxyDated: 0,
		settledUnconfirmed: 0,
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
	redis.eval.mockResolvedValue([])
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
	execTransaction.mockImplementation(async (operations: (() => unknown)[]) =>
		Promise.all(operations.map((op) => op())),
	)
	redis.multi.mockImplementation(() => {
		const operations: (() => unknown)[] = []
		const txn = {
			set: (key: string, value: unknown, options?: unknown) => {
				operations.push(() => redis.set(key, value, options))
				return txn
			},
			del: (key: string) => {
				operations.push(() => redis.del(key))
				return txn
			},
			exec: () => execTransaction(operations),
		}
		return txn
	})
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
	expect(logger.warn).not.toHaveBeenCalled()
})

it('returns a shared backoff after Redis fails post-insert without advancing coverage or the cursor', async () => {
	const cursor = {
		sweep: {
			after: { id: 'existing', requestedAt: '2026-11-28T08:00:00.000Z' },
		},
	}
	const coverage = { completedThrough: '2026-11-28T09:00:00.000Z' }
	data.set(DROVR_CONFIRMATION_RECENT_CURSOR, cursor)
	data.set(DROVR_CONFIRMATION_COVERAGE_KEY, coverage)
	const inserted = vi.fn()
	observe.mockImplementationOnce(async ({ onPage }) => {
		inserted()
		await onPage(null)
		return receipt({ read: 1, confirmed: 1 })
	})
	execTransaction.mockRejectedValueOnce(new Error('Redis unavailable'))
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	const retryAt = now + 90_000 + QUARTER_MS
	await expect(run(logger)).resolves.toEqual({
		status: 'redis-backoff',
		retryAt,
	})
	expect(inserted).toHaveBeenCalledOnce()
	expect(data.get(DROVR_CONFIRMATION_RECENT_CURSOR)).toEqual(cursor)
	expect(data.get(DROVR_CONFIRMATION_COVERAGE_KEY)).toEqual(coverage)
	expect(data.get(DROVR_CONFIRMATION_HOLD_KEY)).toEqual({
		retryAt,
		failures: 1,
	})
	expect(logger.warn).toHaveBeenCalledWith(
		'subscriber_funnel.drovr_signup_metrics_redis_backoff',
		{ phase: 'save-page', retryAt },
	)
	now += QUARTER_MS
	await expect(run()).resolves.toEqual({ status: 'backoff', retryAt })
	expect(observe).toHaveBeenCalledTimes(2)
	now += QUARTER_MS
	await run()
	expect(observe.mock.calls[2]?.[0].cursor).toEqual(cursor)
})

it.each([1, 10])(
	'only rejects coverage for systemic 404s (%s reads)',
	async (reads) => {
		const cursor = {
			sweep: {
				after: { id: 'saved', requestedAt: '2026-11-28T08:00:00.000Z' },
			},
		}
		const priorCoverage = { completedThrough: '2026-11-28T09:00:00.000Z' }
		data.set(DROVR_CONFIRMATION_RECENT_CURSOR, cursor)
		data.set(DROVR_CONFIRMATION_COVERAGE_KEY, priorCoverage)
		if (reads === 10)
			data.set(DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY, Array(50).fill(false))
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(null, { status: 404 })),
		)
		observe.mockImplementation(async ({ read, onPage, tier }) => {
			const count =
				tier === 'recent'
					? reads - (reads === 10 ? 1 : 0)
					: reads === 10
						? 1
						: 0
			for (let n = 0; n < count; n++) await read(`test-${tier}-${n}`)
			await onPage(null)
			return receipt({ read: count, unavailable: count }, null, {
				'not-found': count,
			})
		})
		const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
		const result = await run(logger)
		if (reads === 10) {
			expect(result).toEqual({
				status: 'permanent-refusal-backoff',
				retryAt: now + QUARTER_MS,
			})
			expect(data.get(DROVR_CONFIRMATION_RECENT_CURSOR)).toEqual(cursor)
			expect(data.get(DROVR_CONFIRMATION_COVERAGE_KEY)).toEqual(priorCoverage)
			expect(data.has(DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY)).toBe(false)
			expect(logger.error).toHaveBeenCalledWith(
				'subscriber_funnel.drovr_signup_metrics_permanent_refusal_backoff',
				{
					providerReads: 10,
					permanentRefusals: 10,
					sampledReads: 50,
					sampledPermanentRefusals: 10,
					retryAt: now + QUARTER_MS,
				},
			)
		} else {
			expect(result).toMatchObject({ counts: { read: 1, unavailable: 1 } })
			expect(data.has(DROVR_CONFIRMATION_RECENT_CURSOR)).toBe(false)
			expect(data.get(DROVR_CONFIRMATION_COVERAGE_KEY)).toEqual({
				completedThrough: new Date(now).toISOString(),
			})
			expect(logger.error).not.toHaveBeenCalled()
		}
	},
)

it('registers exactly one confirmation cron in allFunctions with no retries and concurrency one', () => {
	const source = ts.createSourceFile(
		'inngest.config.ts',
		readFileSync(new URL('../inngest.config.ts', import.meta.url), 'utf8'),
		ts.ScriptTarget.Latest,
		true,
	)
	const functions = source.statements
		.filter(ts.isVariableStatement)
		.flatMap((statement) => [...statement.declarationList.declarations])
		.find(
			(declaration) => declaration.name.getText(source) === 'allFunctions',
		)?.initializer
	if (!functions || !ts.isArrayLiteralExpression(functions))
		throw new Error('Expected allFunctions array')
	expect(
		functions.elements.filter(
			(element) => element.getText(source) === 'drovrSignupConfirmationMetrics',
		),
	).toHaveLength(1)
	expect(metricsRegistration?.[0]).toMatchObject({ retries: 0, concurrency: 1 })
})

it('backs off on the third four-read 404 poll even when no single poll reaches ten', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(null, { status: 404 })),
	)
	observe.mockImplementation(async ({ tier, read, onPage }) => {
		const count = tier === 'recent' ? 4 : 0
		for (let n = 0; n < count; n++) await read(`test-${n}`)
		await onPage(null)
		return receipt({ read: count, unavailable: count }, null, {
			'not-found': count,
		})
	})
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	for (let poll = 0; poll < 2; poll++) {
		await expect(run(logger)).resolves.toMatchObject({ counts: { read: 4 } })
		expect(logger.error).not.toHaveBeenCalled()
		now += QUARTER_MS
	}
	const recentCoverage = data.get(DROVR_CONFIRMATION_COVERAGE_KEY)
	const terminalCoverage = data.get(DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY)
	await expect(run(logger)).resolves.toEqual({
		status: 'permanent-refusal-backoff',
		retryAt: now + QUARTER_MS,
	})
	expect(data.get(DROVR_CONFIRMATION_COVERAGE_KEY)).toEqual(recentCoverage)
	expect(data.get(DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY)).toEqual(
		terminalCoverage,
	)
	expect(redis.set).toHaveBeenCalledWith(
		DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY,
		Array(12).fill(true),
		{ px: DROVR_CONFIRMATION_REFUSAL_SAMPLE_TTL_MS },
	)
	expect(logger.error).toHaveBeenCalledWith(
		'subscriber_funnel.drovr_signup_metrics_permanent_refusal_backoff',
		{
			providerReads: 4,
			permanentRefusals: 4,
			sampledReads: 12,
			sampledPermanentRefusals: 12,
			retryAt: now + QUARTER_MS,
		},
	)
})

it('advances past a persistent 404 cluster on attempt six and still alarms', async () => {
	const cursor = {
		sweep: { after: { id: 'saved', requestedAt: '2026-11-28T08:00:00.000Z' } },
	}
	const priorCoverage = { completedThrough: '2026-11-28T09:00:00.000Z' }
	data.set(DROVR_CONFIRMATION_RECENT_CURSOR, cursor)
	data.set(DROVR_CONFIRMATION_BACKFILL_CURSOR, cursor)
	data.set(DROVR_CONFIRMATION_COVERAGE_KEY, priorCoverage)
	const fetcher = vi.fn(async () => new Response(null, { status: 404 }))
	vi.stubGlobal('fetch', fetcher)
	observe.mockImplementation(async ({ tier, read, onPage }) => {
		const count = tier === 'recent' ? 8 : 2
		for (let i = 0; i < count; i++) await read(`${tier}-${i}`)
		await onPage(null)
		return receipt({ read: count, unavailable: count }, null, {
			'not-found': count,
		})
	})
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	for (let held = 0; held < 5; held++) {
		await expect(run(logger)).resolves.toMatchObject({
			status: 'permanent-refusal-backoff',
		})
		expect(data.get(DROVR_CONFIRMATION_RECENT_CURSOR)).toEqual(cursor)
		expect(data.get(DROVR_CONFIRMATION_BACKFILL_CURSOR)).toEqual(cursor)
		expect(data.get(DROVR_CONFIRMATION_COVERAGE_KEY)).toEqual(priorCoverage)
		expect(data.has(DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY)).toBe(false)
		now = confirmationHold.parse(data.get(DROVR_CONFIRMATION_HOLD_KEY)).retryAt
	}
	await expect(run(logger)).resolves.toMatchObject({
		counts: { read: 10, unavailable: 10, confirmed: 0 },
		unavailableByReason: { 'not-found': 10 },
	})
	expect(fetcher).toHaveBeenCalledTimes(60)
	expect(data.has(DROVR_CONFIRMATION_RECENT_CURSOR)).toBe(false)
	expect(data.has(DROVR_CONFIRMATION_BACKFILL_CURSOR)).toBe(false)
	expect(data.get(DROVR_CONFIRMATION_COVERAGE_KEY)).toEqual({
		completedThrough: new Date(now).toISOString(),
	})
	expect(data.get(DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY)).toEqual({
		completedThrough: confirmationTerminalBefore(now),
	})
	expect(data.has(DROVR_CONFIRMATION_HOLD_KEY)).toBe(false)
	expect(logger.error).toHaveBeenCalledWith(
		'subscriber_funnel.drovr_signup_metrics_permanent_refusal_advanced',
		expect.objectContaining({
			permanentRefusalBackoffs: 5,
			skippedUnavailable: 10,
		}),
	)

	now += QUARTER_MS
	await expect(run(logger)).resolves.toMatchObject({
		status: 'permanent-refusal-backoff',
	})
	expect(data.get(DROVR_CONFIRMATION_HOLD_KEY)).toMatchObject({
		permanentRefusalBackoffs: 1,
	})
})

it('uses the last completed terminal watermark as the next lower bound', async () => {
	observe.mockImplementation(async ({ onPage }) => {
		await onPage(null)
		return receipt()
	})
	const first = confirmationTerminalBefore(now)
	await run()
	expect(data.get(DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY)).toEqual({
		completedThrough: first,
	})
	now += QUARTER_MS
	await run()
	expect(observe.mock.calls[3]?.[0]).toMatchObject({
		tier: 'daily',
		backfillAfter: first,
		backfillBefore: confirmationTerminalBefore(now),
	})
})

it('backs off on a thrown scan select without moving the saved cursor', async () => {
	const { observeDrovrSignupConfirmations } = await vi.importActual<
		typeof import('@/lib/subscriber-marketing/drovr-signup-confirmation-metrics.server')
	>('@/lib/subscriber-marketing/drovr-signup-confirmation-metrics.server')
	const cursor = {
		sweep: {
			after: { id: 'existing', requestedAt: '2026-11-28T08:00:00.000Z' },
		},
	}
	data.set(DROVR_CONFIRMATION_RECENT_CURSOR, cursor)
	const select = vi.fn(() => {
		throw new Error('selection outage')
	})
	const read = vi.fn()
	observe.mockImplementationOnce((input) =>
		observeDrovrSignupConfirmations({
			...input,
			database: { select },
			read,
		}),
	)
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	const retryAt = now + 90_000 + QUARTER_MS
	await expect(run(logger)).resolves.toEqual({
		status: 'database-backoff',
		retryAt,
	})
	expect(select).toHaveBeenCalledOnce()
	expect(read).not.toHaveBeenCalled()
	expect(data.get(DROVR_CONFIRMATION_RECENT_CURSOR)).toEqual(cursor)
	expect(data.has(DROVR_CONFIRMATION_COVERAGE_KEY)).toBe(false)
	expect(logger.warn).toHaveBeenCalledWith(
		'subscriber_funnel.drovr_signup_metrics_database_backoff',
		{ phase: 'scan-select', retryAt },
	)
	now += QUARTER_MS
	await expect(run()).resolves.toEqual({ status: 'backoff', retryAt })
	now += QUARTER_MS
	await run()
	expect(observe.mock.calls[1]?.[0].cursor).toEqual(cursor)
	expect(data.has(DROVR_CONFIRMATION_HOLD_KEY)).toBe(false)
})

it('keeps the recovery hold if the blocked cursor and provider hold cannot commit together', async () => {
	const cursor = {
		sweep: {
			after: null,
			blocked: { id: 'refused', requestedAt: '2026-11-28T08:00:00.000Z' },
		},
	}
	const refusal = { httpStatus: 429, retryAt: now + 60_000 }
	observe.mockImplementationOnce(async ({ onPage }) => {
		await onPage(cursor, refusal)
		return receipt({ read: 1, unavailable: 1 }, refusal, { 'rate-limited': 1 })
	})
	execTransaction.mockRejectedValueOnce(new Error('cannot commit'))
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	const retryAt = now + 90_000 + QUARTER_MS
	await expect(run(logger)).resolves.toEqual({
		status: 'redis-backoff',
		retryAt,
	})
	expect(data.has(DROVR_CONFIRMATION_RECENT_CURSOR)).toBe(false)
	expect(data.get(DROVR_CONFIRMATION_HOLD_KEY)).toEqual({
		retryAt,
		failures: 1,
	})
	expect(logger.warn).toHaveBeenCalledWith(
		'subscriber_funnel.drovr_signup_metrics_redis_backoff',
		{ phase: 'finish-poll', retryAt },
	)
	expect(observe).toHaveBeenCalledTimes(1)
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
	redis.eval.mockResolvedValueOnce([`raw:${member}`])
	observe.mockImplementationOnce(async ({ rechecks, maxReads }) => {
		expect(maxReads).toBe(40)
		expect(
			rechecks.map(({ position }: { position: unknown }) => position),
		).toEqual([{ requestedAt, id }])
		await rechecks[0].complete()
		return receipt({ read: 1 })
	})
	await run()
	expect(redis.eval).toHaveBeenLastCalledWith(
		expect.stringContaining("'BYSCORE', 'LIMIT', 0, ARGV[2]"),
		[DROVR_CONFIRMATION_RECHECK_KEY],
		[now, 10],
	)
	expect(redis.zrem).toHaveBeenCalledWith(
		DROVR_CONFIRMATION_RECHECK_KEY,
		member,
	)
})

it('schedules the final repeat read at the window boundary rather than a day later', async () => {
	const requestedAt = new Date(now - 21 * 86_400_000).toISOString()
	const member = 'repeat:' + requestedAt + '|last'
	redis.eval.mockResolvedValueOnce(['raw:' + member])
	observe.mockImplementationOnce(async ({ rechecks }) => {
		await rechecks[0].complete(true)
		return receipt({ read: 1 })
	})
	await run()
	expect(redis.zadd).toHaveBeenCalledWith(
		DROVR_CONFIRMATION_RECHECK_KEY,
		{ xx: true },
		{ score: now + 1000, member },
	)
})

it.each(['', 'repeat:'])(
	'defers a failed %s recheck one day without restoring a removed member',
	async (prefix) => {
		const member = prefix + new Date(now - 86_400_000).toISOString() + '|failed'
		redis.eval.mockResolvedValueOnce(['raw:' + member])
		observe.mockImplementationOnce(async ({ rechecks }) => {
			await rechecks[0].defer()
			return receipt({ read: 1, unavailable: 1 }, { httpStatus: 503 })
		})
		await run()
		expect(redis.zadd).toHaveBeenCalledWith(
			DROVR_CONFIRMATION_RECHECK_KEY,
			{ xx: true },
			{ score: now + 86_400_000, member },
		)
		expect(redis.zrem).not.toHaveBeenCalled()
	},
)

it('warns once and drops a repeat three days after its final read was due', async () => {
	const member =
		'repeat:' + new Date(now - 24 * 86_400_000 - 1000).toISOString() + '|missed'
	redis.eval.mockResolvedValueOnce(['raw:' + member])
	redis.zrem.mockResolvedValueOnce(1)
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	await run(logger)
	expect(observe.mock.calls[0]?.[0].rechecks).toEqual([])
	expect(redis.zrem).toHaveBeenCalledWith(
		DROVR_CONFIRMATION_RECHECK_KEY,
		member,
	)
	expect(logger.warn).toHaveBeenCalledWith(
		'subscriber_funnel.drovr_signup_metrics_repeat_expired',
		{ contactId: 'missed' },
	)
})

it('gives an overdue repeat a final read and retires it even if still unconfirmed', async () => {
	const requestedAt = new Date(now - 22 * 86_400_000).toISOString()
	const member = 'repeat:' + requestedAt + '|last'
	redis.eval.mockResolvedValueOnce(['raw:' + member])
	observe.mockImplementationOnce(async ({ rechecks }) => {
		expect(rechecks).toMatchObject([
			{ repeat: true, position: { requestedAt, id: 'last' } },
		])
		await rechecks[0].complete(true)
		return receipt({ read: 1 })
	})
	await run()
	expect(redis.zrem).toHaveBeenCalledWith(
		DROVR_CONFIRMATION_RECHECK_KEY,
		member,
	)
	expect(redis.zadd).not.toHaveBeenCalled()
})

it('ZREMs expired and schema-invalid recheck members verbatim before running the good ones', async () => {
	const invalid = [
		'garbage',
		' { "oops": 1 } ',
		'2026-11-28T08:00:00.000Z|',
		`${new Date(now - 22 * 86_400_000).toISOString()}|expired`,
	]
	const requestedAt = '2026-11-28T08:00:00.000Z'
	redis.eval.mockResolvedValueOnce(
		[...invalid, `${requestedAt}|good`].map((member) => `raw:${member}`),
	)
	observe.mockImplementationOnce(async ({ rechecks }) => {
		expect(redis.zrem).toHaveBeenCalledWith(
			DROVR_CONFIRMATION_RECHECK_KEY,
			...invalid,
		)
		expect(
			rechecks.map(({ position }: { position: unknown }) => position),
		).toEqual([{ requestedAt, id: 'good' }])
		return receipt()
	})
	await run()
})

it('sums new provider-dated and proxy-dated writes separately in the poll log', async () => {
	observe.mockResolvedValueOnce(
		receipt({
			read: 2,
			confirmed: 2,
			confirmedProviderDated: 1,
			confirmedProxyDated: 1,
		}),
	)
	observe.mockResolvedValueOnce(
		receipt({ read: 1, confirmed: 1, confirmedProxyDated: 1 }),
	)
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	await run(logger)
	expect(logger.info).toHaveBeenCalledWith(
		'subscriber_funnel.drovr_signup_metrics_observed',
		expect.objectContaining({
			counts: expect.objectContaining({
				confirmed: 3,
				confirmedProviderDated: 1,
				confirmedProxyDated: 2,
			}),
		}),
	)
})

it.each([
	['provider', ['transport', 'timeout', 'invalid-body']],
	[
		'database',
		['event-write-failed', 'event-write-failed', 'event-write-failed'],
	],
] as const)(
	'holds both lanes through a sustained %s outage and retries the saved cursor after each hold',
	async (_backend, reasons) => {
		const cursor = {
			sweep: {
				after: null,
				blocked: { id: 'ce-2', requestedAt: '2026-11-29T08:00:00.000Z' },
			},
		}
		for (const reason of reasons) {
			const prior = data.get(DROVR_CONFIRMATION_HOLD_KEY) as
				| { failures: number }
				| undefined
			observe.mockImplementationOnce(async (input) => {
				expect(input.cursor).toEqual(prior ? cursor : null)
				await input.onPage(cursor, {})
				return reason === 'event-write-failed'
					? receipt({ read: 1, failed: 1 }, {})
					: receipt({ read: 1, unavailable: 1 }, {}, { [reason]: 1 })
			})
			const failures = (prior?.failures ?? 0) + 1
			const retryAt = now + QUARTER_MS * 2 ** (failures - 1)
			await run()
			expect(data.get(DROVR_CONFIRMATION_HOLD_KEY)).toEqual({
				retryAt,
				failures,
			})
			await expect(run()).resolves.toEqual({ status: 'backoff', retryAt })
			now = retryAt
		}
		expect(observe).toHaveBeenCalledTimes(3)
	},
)

it('uses one cron, with one wall-quarter claim and 50 combined reads', async () => {
	expect(metricsTriggers).toEqual([{ cron: '2,17,32,47 * * * *' }])
	const cursor = {
		sweep: { after: { id: 'ce-1', requestedAt: '2026-11-28T13:00:00.000Z' } },
	}
	observe.mockImplementation(async (input) => {
		if (input.tier === 'recent') await input.onPage(cursor)
		else expect(data.has(DROVR_CONFIRMATION_RECENT_CURSOR)).toBe(false)
		return receipt({ read: input.maxReads, confirmed: 1 })
	})
	await expect(run()).resolves.toMatchObject({
		counts: { read: 50, confirmed: 2 },
	})
	expect(data.get(DROVR_CONFIRMATION_RECENT_CURSOR)).toEqual(cursor)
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
			await onPage(cursor, {
				httpStatus: outcome.httpStatus,
				retryAt: outcome.retryAt,
			})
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

it('warns on a quiet night of healthy reads without error-level alarms', async () => {
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	observe.mockResolvedValue(receipt({ read: 1 }))
	for (let i = 0; i < 32; i++) {
		await run(logger)
		now += QUARTER_MS
	}
	expect(logger.warn).toHaveBeenCalledTimes(30)
	expect(logger.warn).toHaveBeenLastCalledWith(
		'subscriber_funnel.drovr_signup_metrics_zero_facts',
		expect.objectContaining({
			consecutiveZeroEvidencePolls: 32,
			consecutiveUnavailablePolls: 0,
		}),
	)
	expect(logger.error).not.toHaveBeenCalled()
	observe.mockResolvedValue(receipt({ read: 1, duplicates: 1 }))
	await run(logger)
	expect(data.get(DROVR_CONFIRMATION_STREAK_KEY)).toBe(0)
})

it('round-trips cursor and backoff with the production Redis.fromEnv client defaults', async () => {
	vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example.test')
	vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'synthetic')
	const wire = new Map<string, string>()
	const requests: unknown[] = []
	// Opt in with a disposable Unix-socket Redis; never use a remote backend.
	const socket = process.env.AIH_DISPOSABLE_REDIS_TEST_SOCKET
	const encode = (value: unknown): unknown =>
		Array.isArray(value)
			? value.map(encode)
			: typeof value === 'string'
				? Buffer.from(value).toString('base64')
				: value
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url, init) => {
			const commands = JSON.parse(String(init.body))
			const batched = String(url).endsWith('/pipeline')
			expect(new Headers(init.headers).get('Upstash-Encoding')).toBe('base64')
			const command = (args: [string, string, string, ...unknown[]]) => {
				const [op, key, value, ...rest] = args
				requests.push(args)
				if (socket) {
					const reply = execFileSync(
						'redis-cli',
						['-s', socket, '--json', ...args.map(String)],
						{ encoding: 'utf8', timeout: 500 },
					)
					return { result: encode(JSON.parse(reply)) }
				}
				if (op === 'set') {
					wire.set(key, value)
					return { result: encode('OK') }
				}
				return { result: encode(wire.get(key) ?? null) }
			}
			return Response.json(batched ? commands.map(command) : command(commands))
		}),
	)
	const { getConfirmationRedis } = await vi.importActual<
		typeof import('@/lib/subscriber-marketing/drovr-confirmation-redis.server')
	>('@/lib/subscriber-marketing/drovr-confirmation-redis.server')
	const client = getConfirmationRedis()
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
		JSON.stringify(hold),
		'px',
		60_000,
	])
	if (!socket) return

	const key = DROVR_CONFIRMATION_RECHECK_KEY
	const member = `${new Date(now - 86_400_000).toISOString()}|on-time`
	const bad = ' { "invalid": true } '
	await client.del(key)
	try {
		expect(
			await client.zadd(key, { nx: true }, { score: now - 1, member }),
		).toBe(1)
		expect(
			await client.zadd(key, { nx: true }, { score: now + 1, member }),
		).toBe(0)
		await client.zadd(
			key,
			{ score: now - 2, member: bad },
			{ score: now + 1, member: 'future' },
		)
		expect(
			await client.zrange(key, 0, now, { byScore: true, offset: 1, count: 1 }),
		).toEqual([member])
		redis.eval.mockImplementation((script, keys, args) =>
			client.eval(script, keys, args),
		)
		redis.zrem.mockImplementation((key, ...members) =>
			client.zrem(key, ...members),
		)
		observe.mockImplementationOnce(async ({ rechecks }) => {
			expect(rechecks).toHaveLength(1)
			await rechecks[0].complete()
			return receipt({ read: 1 })
		})
		await run()
		expect(redis.zrem).toHaveBeenCalledWith(key, bad)
		expect(redis.zrem).toHaveBeenCalledWith(key, member)
		expect(await client.zrange(key, 0, -1)).toEqual(['future'])
	} finally {
		await client.del(
			key,
			DROVR_CONFIRMATION_BACKFILL_CURSOR,
			DROVR_CONFIRMATION_HOLD_KEY,
		)
	}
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
