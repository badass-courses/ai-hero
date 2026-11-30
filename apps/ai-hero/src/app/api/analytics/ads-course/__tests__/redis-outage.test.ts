import { Redis } from '@upstash/redis'
import { NextRequest } from 'next/server'
import { afterEach, expect, it, vi } from 'vitest'

const { appRedisGet } = vi.hoisted(() => ({ appRedisGet: vi.fn() }))
vi.mock('@/server/redis-client', () => ({ redis: { get: appRedisGet } }))

vi.mock('@/db', async () => {
	const { sql } = await import('drizzle-orm')
	return {
		db: {
			select(fields: Record<string, unknown>) {
				const aggregate = Object.fromEntries(
					Object.keys(fields).map((key) => [key, 3]),
				)
				const result = Promise.resolve(
					'value' in fields || 'conversionEvents' in fields ? [aggregate] : [],
				)
				const query = {
					from: () => query,
					where: () => query,
					groupBy: () => query,
					innerJoin: () => query,
					orderBy: () => query,
					limit: () => query,
					getSQL: () => sql`SELECT 1`,
					then: result.then.bind(result),
				}
				return query
			},
		},
	}
})
vi.mock('@/lib/google-ads-conversion-upload', async (original) => ({
	...(await original<object>()),
	readGoogleAdsConversionUploadConfig: () => ({
		customerId: '1',
		loginCustomerId: '2',
		developerToken: 'fixture',
		clientId: 'fixture',
		clientSecret: 'fixture',
		refreshToken: 'fixture',
	}),
}))
vi.mock('@/lib/subscriber-marketing/learner-flow-summary', () => ({
	getLearnerFlowAggregateSummary: async () => ({
		assertion: { passed: true },
		counts: {},
	}),
}))
vi.mock('@/server/ability-for-request', () => ({
	getUserAbilityForRequest: async () => ({
		user: { id: 'operator' },
		ability: { can: () => true },
	}),
}))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))

import { getLocalSignupConversionStatus } from '@/lib/signup-conversion-status'

const unknownCoverage = {
	coverageStatus: 'unknown',
	allProvisional: true,
	coveredThrough: null,
}
afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	appRedisGet.mockReset()
})

it.each(['constructor-error', 'error', 'hang', 'healthy'] as const)(
	'returns Analytics and operator metrics with Redis mode %s',
	async (failure) => {
		vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.fixture.test')
		vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'fixture')
		vi.stubEnv('AIH_SUPPORT_REPORT_READ_TOKEN', '')
		const fromEnv =
			failure === 'constructor-error'
				? vi.spyOn(Redis, 'fromEnv').mockImplementation(() => {
						throw new Error('missing Redis environment')
					})
				: null
		const published = { state: 'fixture-report', snapshotDate: '2026-11-01' }
		appRedisGet.mockImplementation(() => {
			if (failure === 'healthy')
				return new Promise((resolve) =>
					setTimeout(
						() =>
							resolve({
								schemaVersion: 'aih.learner-flow.published.v1',
								publishedAt: '2026-11-01',
								report: published,
							}),
						850,
					),
				)
			if (failure === 'hang') return new Promise(() => {})
			return Promise.reject(new Error('app Redis unavailable'))
		})
		let redisReads = 0
		let aborts = 0
		vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
			const host = new URL(input).hostname
			if (host === 'oauth2.googleapis.com')
				return Response.json({ access_token: 'fixture' })
			if (host === 'googleads.googleapis.com') return Response.json([])
			expect(host).toBe('redis.fixture.test')
			redisReads++
			if (failure === 'healthy')
				return Response.json({ result: [null, null, null] })
			if (failure === 'error')
				return Response.json({ error: 'fixture failure' }, { status: 503 })
			const signal = init?.signal
			if (!signal) throw new Error('Redis fixture expected an abort signal')
			return new Promise<Response>((_, reject) =>
				signal.addEventListener(
					'abort',
					() => {
						aborts++
						reject(signal.reason)
					},
					{ once: true },
				),
			)
		})
		const { GET } = await import('../route')
		const [response, status] = await Promise.all([
			GET(new NextRequest('http://localhost/api/analytics/ads-course')),
			getLocalSignupConversionStatus({
				startAt: new Date('2026-11-01'),
				endAt: new Date('2026-11-02'),
			}),
		])
		expect(appRedisGet).toHaveBeenCalledOnce()
		expect(appRedisGet).toHaveBeenCalledWith('aih:learner-flow:current-report')
		if (fromEnv) expect(fromEnv).toHaveBeenCalledTimes(2)
		expect(redisReads).toBe(fromEnv ? 0 : 2)
		expect(aborts).toBe(failure === 'hang' ? 2 : 0)
		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({
			ok: true,
			data: {
				funnel: {
					stages: { uniqueSignups: { range: 3 } },
					confirmationCoverage: unknownCoverage,
				},
				ads: { totals: { allSourceSignups: 3 } },
				flowReport:
					failure === 'healthy'
						? published
						: {
								state: 'unavailable',
								reason:
									failure === 'hang'
										? 'support_report_timeout'
										: 'support_report_token_missing',
							},
			},
		})
		expect(status).toMatchObject({
			allSourceSignups: { uniqueSignups: 3 },
			confirmationCoverage: unknownCoverage,
		})
	},
	8_000,
)
