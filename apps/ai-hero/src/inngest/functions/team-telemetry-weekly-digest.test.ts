import { readFileSync } from 'node:fs'
import { TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT } from '@/inngest/events/team-telemetry-weekly-digest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { teamTelemetryWeeklyDigest } from './team-telemetry-weekly-digest'

const mocks = vi.hoisted(() => ({
	user: vi.fn(),
	managed: vi.fn(),
	unlinked: vi.fn(),
	read: vi.fn(),
	info: vi.fn(),
	error: vi.fn(),
	postmark: vi.fn(),
	hgetall: vi.fn(),
	hmget: vi.fn(),
	hdel: vi.fn(),
	eval: vi.fn(),
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (config: unknown, trigger: unknown, handler: unknown) => ({
			config,
			trigger,
			handler,
		}),
	},
}))
vi.mock('@/env.mjs', () => ({
	env: {
		NEXT_PUBLIC_URL: 'https://example.test',
		NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.test',
		POSTMARK_API_KEY: 'fixture-key',
	},
}))
vi.mock('@/db', () => ({ db: { query: { users: { findFirst: mocks.user } } } }))
vi.mock('@/db/schema', () => ({ users: { id: 'id' } }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: vi.fn() }))
vi.mock('@/server/redis-client', () => ({ redis: mocks }))
vi.mock('@/server/logger', () => ({
	log: { info: mocks.info, error: mocks.error },
}))
vi.mock('@/lib/team-purchases', () => ({
	getTeamPurchasesForMember: mocks.managed,
	getUnlinkedBulkPurchasesForUser: mocks.unlinked,
}))
vi.mock('@/lib/analytics/team-telemetry-query', () => ({
	readTeamTelemetry: mocks.read,
}))

const sub = {
	teamId: 'pool',
	userId: 'owner',
	enabled: true,
	columnMode: 'both',
	includeBom: true,
	updatedAt: '2026-12-01T00:00:00Z',
}
const subscriptions = { 'pool:owner': sub }
const timestamp = '2026-12-14T13:00:00Z'
const fn = teamTelemetryWeeklyDigest as unknown as {
	trigger: unknown
	handler: (args: {
		event: { name: string; ts: number; data: unknown }
		step: { run: (id: string, action: () => unknown) => Promise<unknown> }
	}) => Promise<unknown>
}
const run = vi.fn(async (_id: string, action: () => unknown) => action())
const invoke = (data?: unknown) =>
	fn.handler({
		event: {
			name: data
				? TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT
				: 'inngest/scheduled.timer',
			ts: Date.parse(timestamp),
			data: data ?? {},
		},
		step: { run },
	})

beforeEach(() => {
	vi.resetAllMocks()
	run.mockImplementation(async (_id, action) => action())
	vi.stubEnv('VERCEL_ENV', 'production')
	vi.stubGlobal('fetch', mocks.postmark)
	mocks.info.mockResolvedValue(undefined)
	mocks.error.mockResolvedValue(undefined)
	mocks.hgetall.mockResolvedValue(subscriptions)
	mocks.hmget.mockResolvedValue(subscriptions)
	mocks.managed.mockResolvedValue([{ bulkCouponId: 'pool', status: 'Valid' }])
	mocks.unlinked.mockResolvedValue([])
	mocks.user.mockResolvedValue({
		email: 'current@example.test',
		emailVerified: new Date(),
	})
	mocks.read.mockResolvedValue({
		schemaVersion: '2026-12-18.v1',
		pii: true,
		asOf: timestamp,
		team: {
			teamId: 'pool',
			productId: 'course',
			productName: 'Course',
			organizationName: null,
			seatsBought: 2,
			seatsRedeemed: 1,
			seatsUnredeemed: 1,
		},
		modules: [],
		rows: [
			{
				email: 'learner@example.test',
				name: 'Learner',
				redeemedAt: timestamp,
				signedIn: false,
				lastActiveAt: null,
				lessonsCompleted: 0,
				openRequiredLessons: 1,
				completionPercent: 0,
				byModule: {},
			},
		],
	})
	mocks.postmark.mockImplementation(async () => Response.json({ ErrorCode: 0 }))
	const claims = new Map<string, string>()
	mocks.eval.mockImplementation(
		async (script: string, keys: string[], args: string[]) => {
			const key = keys[0]!
			const token = args[0]!
			if (script.includes("redis.call('SET'")) {
				const current = claims.get(key)
				if (!current) {
					claims.set(key, token)
					return 1
				}
				return current === token ? 1 : 0
			}
			if (script.includes("redis.call('DEL'")) {
				if (claims.get(key) === token) {
					claims.delete(key)
					return 1
				}
				return 0
			}
			return 0
		},
	)
})
afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})

describe('weekly digest workflow', () => {
	it('registers Monday at 13:00 UTC and a filtered manual run', () => {
		expect(fn.trigger).toEqual([
			{ cron: 'TZ=UTC 0 13 * * 1' },
			{ event: TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT },
		])
		const source = readFileSync(
			new URL('../inngest.config.ts', import.meta.url),
			'utf8',
		)
		expect(source.match(/^\s*teamTelemetryWeeklyDigest,$/gm)).toHaveLength(1)
	})

	it('audits only metadata and sends once per week to the current verified account', async () => {
		mocks.user.mockResolvedValueOnce({
			email: 'before@example.test',
			emailVerified: new Date(),
		})
		expect(await invoke()).toEqual(['sent'])
		expect(run.mock.calls.map(([id]) => id)).toEqual([
			'weekly-digest-targets',
			'2026-W51:pool:owner',
		])
		expect(await invoke()).toEqual(['already_sent'])
		expect(mocks.managed).toHaveBeenCalledWith('owner')
		expect(mocks.user).toHaveBeenCalledTimes(3)
		expect(mocks.eval).toHaveBeenCalledWith(
			expect.stringContaining("redis.call('SET'"),
			[expect.stringContaining('2026-W51:pool:owner')],
			[expect.any(String), '1209600'],
		)
		expect(mocks.postmark).toHaveBeenCalledTimes(1)
		const message = JSON.parse(mocks.postmark.mock.calls[0]?.[1].body)
		expect(message.To).toBe('current@example.test')
		expect(message.TextBody).toContain('https://example.test/team')
		const csv = Buffer.from(message.Attachments[0].Content, 'base64').toString(
			'utf8',
		)
		expect(csv.startsWith('\uFEFFemail,')).toBe(true)
		expect(csv).toContain('learner@example.test')
		expect(mocks.info.mock.calls).toEqual([
			[
				'team.telemetry.read',
				{
					viewerId: 'owner',
					teamId: 'pool',
					weekKey: '2026-W51',
					rowCount: 1,
					format: 'csv',
					surface: 'weekly_email',
				},
			],
		])
		expect(
			JSON.stringify(await Promise.all(run.mock.results.map((r) => r.value))),
		).not.toMatch(/@|email,|Content/)
		expect(
			await invoke({
				teamId: 'pool',
				userId: 'owner',
				forceWeekKey: '2026-W52',
			}),
		).toEqual(['sent'])
	})

	it('rechecks grants after listing and removes a revoked manager before reading', async () => {
		mocks.managed.mockResolvedValue([
			{ bulkCouponId: 'other', status: 'Valid' },
		])
		expect(await invoke()).toEqual(['skipped_revoked'])
		expect(mocks.hdel).toHaveBeenCalledWith(expect.any(String), 'pool:owner')
		expect(mocks.info).toHaveBeenCalledWith(
			'team_telemetry.weekly_digest.skipped_revoked',
			{
				viewerId: 'owner',
				teamId: 'pool',
				weekKey: '2026-W51',
			},
		)
		expect(mocks.read).not.toHaveBeenCalled()
		expect(mocks.eval).not.toHaveBeenCalled()
		expect(mocks.postmark).not.toHaveBeenCalled()
	})

	it('checks access and opt-in again between reading the matrix and dispatch', async () => {
		mocks.managed
			.mockResolvedValueOnce([{ bulkCouponId: 'pool', status: 'Valid' }])
			.mockResolvedValueOnce([])
		expect(await invoke()).toEqual(['skipped_revoked'])
		expect(mocks.hdel).toHaveBeenCalledWith(expect.any(String), 'pool:owner')
		mocks.hmget.mockResolvedValueOnce(subscriptions).mockResolvedValueOnce(null)
		expect(await invoke()).toEqual(['disabled'])
		expect(mocks.read).toHaveBeenCalledTimes(2)
		expect(mocks.postmark).not.toHaveBeenCalled()
	})

	it('skips missing or unverified accounts and respects a late opt-out', async () => {
		mocks.user.mockResolvedValueOnce(null).mockResolvedValueOnce({
			email: 'current@example.test',
			emailVerified: null,
		})
		expect(await invoke()).toEqual(['skipped_revoked'])
		expect(await invoke()).toEqual(['skipped_revoked'])
		expect(mocks.hdel).toHaveBeenCalledTimes(2)
		mocks.hmget.mockResolvedValue(null)
		expect(await invoke()).toEqual(['disabled'])
		expect(mocks.read).not.toHaveBeenCalled()
		expect(mocks.postmark).not.toHaveBeenCalled()
	})

	it('filters stale, disabled, malformed and unrelated subscriptions', async () => {
		expect(await invoke({ teamId: 'other' })).toEqual([])
		expect(await invoke({ userId: 'other' })).toEqual([])
		await expect(invoke({ to: 'other@example.test' })).rejects.toThrow(
			'Invalid weekly digest filters',
		)
		mocks.hgetall.mockResolvedValue({
			'pool:owner': { ...sub, enabled: false },
			'other:owner': sub,
			malformed: 'invalid',
		})
		expect(await invoke()).toEqual([])
		expect(mocks.managed).not.toHaveBeenCalled()
	})

	it('releases the claim for pre-dispatch refusals and definite rejections so a retry succeeds', async () => {
		const refused = Object.assign(new Error('connect failed'), {
			code: 'ECONNREFUSED',
		})
		mocks.postmark.mockRejectedValueOnce(refused).mockResolvedValueOnce(
			new Response(JSON.stringify({ ErrorCode: 300 }), { status: 422 }),
		)
		await expect(invoke()).rejects.toThrow('Weekly digest delivery unavailable')
		await expect(invoke()).rejects.toThrow('Weekly digest delivery unavailable')
		expect(await invoke()).toEqual(['sent'])
		expect(mocks.postmark).toHaveBeenCalledTimes(3)
	})

	it('retains the claim on 504 gateway timeouts and unknown fetch drops so it never double-sends', async () => {
		mocks.postmark.mockResolvedValueOnce(
			new Response('gateway timeout', { status: 504 }),
		)
		expect(await invoke()).toEqual(['unconfirmed'])
		expect(await invoke()).toEqual(['already_sent'])
		expect(mocks.postmark).toHaveBeenCalledTimes(1)
		expect(mocks.error).toHaveBeenCalledWith(
			'team_telemetry.weekly_digest.unconfirmed',
			{
				viewerId: 'owner',
				teamId: 'pool',
				weekKey: '2026-W51',
			},
		)

		mocks.postmark.mockRejectedValueOnce(new Error('current@example.test'))
		expect(
			await invoke({
				teamId: 'pool',
				userId: 'owner',
				forceWeekKey: '2026-W52',
			}),
		).toEqual(['unconfirmed'])
		expect(
			await invoke({
				teamId: 'pool',
				userId: 'owner',
				forceWeekKey: '2026-W52',
			}),
		).toEqual(['already_sent'])
	})

	it('recovers an own claim across a lost Redis ack and refuses release from another owner', async () => {
		const { weeklyDigestStore } = await import(
			'@/lib/team-telemetry/digest-store'
		)
		// First write lands, response dropped, SDK retries exact same eval with same token.
		expect(
			await weeklyDigestStore.claimWeekSend('2026-W53', 'pool', 'owner', 'tok-a'),
		).toBe(true)
		expect(
			await weeklyDigestStore.claimWeekSend('2026-W53', 'pool', 'owner', 'tok-a'),
		).toBe(true)
		// Different owner is rejected and cannot release tok-a's claim.
		expect(
			await weeklyDigestStore.claimWeekSend('2026-W53', 'pool', 'owner', 'tok-b'),
		).toBe(false)
		await weeklyDigestStore.releaseWeekSend('2026-W53', 'pool', 'owner', 'tok-b')
		expect(
			await weeklyDigestStore.claimWeekSend('2026-W53', 'pool', 'owner', 'tok-b'),
		).toBe(false)
		// Original owner can release cleanly.
		await weeklyDigestStore.releaseWeekSend('2026-W53', 'pool', 'owner', 'tok-a')
		expect(
			await weeklyDigestStore.claimWeekSend('2026-W53', 'pool', 'owner', 'tok-b'),
		).toBe(true)
	})

	it('skips preview before enumerating subscriptions', async () => {
		vi.stubEnv('VERCEL_ENV', 'preview')
		expect(await invoke()).toEqual({ outcome: 'preview' })
		expect(mocks.hgetall).not.toHaveBeenCalled()
		expect(mocks.postmark).not.toHaveBeenCalled()
	})
})
