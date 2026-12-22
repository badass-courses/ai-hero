import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	Backpressure: class extends Error {
		retryAfterMs = undefined
	},
	env: {
		DROVR_SHADOW_INGEST_URL: 'https://drovr.test/events',
		AIH_PURCHASE_ADDRESS_SWEEP: undefined as string | undefined,
		AIH_ENTITLEMENT_EVENTS_ENABLED: undefined as string | undefined,
	},
	readPage: vi.fn(),
	readCursor: vi.fn(),
	writeCursor: vi.fn(),
	deliver: vi.fn(),
	marks: {} as Record<string, string>,
	retries: new Set<string>(),
	exists: vi.fn(),
	set: vi.fn(),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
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
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/env.mjs', () => ({ env: mocks.env }))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@/server/redis-client', () => ({
	redis: {
		hmget: async () => mocks.marks,
		hset: async (_key: string, values: Record<string, string>) =>
			Object.assign(mocks.marks, values),
		exists: mocks.exists,
		set: mocks.set,
		zadd: async (_key: string, { member }: { member: string }) =>
			mocks.retries.add(member),
		zrange: async () => [...mocks.retries],
		zrem: async (_key: string, member: string) => mocks.retries.delete(member),
		zcard: async () => mocks.retries.size,
		expire: async () => 1,
	},
}))
vi.mock('@/lib/subscriber-marketing/purchase-address-sweep-drizzle', () => ({
	createPurchaseAddressSweepStore: () => ({
		readPage: mocks.readPage,
		contactOwners: async () => new Map(),
		readCursor: mocks.readCursor,
		writeCursor: mocks.writeCursor,
	}),
}))
vi.mock('@/lib/subscriber-marketing/drovr-purchase-resolve', () => ({
	DrovrBackpressureError: mocks.Backpressure,
	DrovrResolveUnavailableError: Error,
	normalizeResolveEmail: (email: string) => email.trim().toLowerCase(),
	resolveDrovrContacts: async ({ emails }: { emails: string[] }) =>
		new Map(
			emails.map((email) => [
				email,
				{ status: 'resolved', contactId: 'contact-minted' },
			]),
		),
	deliverResolvedPurchaseEvents: mocks.deliver,
}))
vi.mock('@/lib/subscriber-marketing/drovr-shadow-emitter', () => ({
	DROVR_AUTHORITY_TENANT_ID: 'org-aihero',
	drovrApiKeyForTenant: () => 'key',
}))

import { PURCHASE_ADDRESS_SWEEP_REQUESTED_EVENT } from '@/inngest/events/purchase-owner'
import { sweepPurchaseOwnerAddress } from './sweep-purchase-owner-address'

const fn = sweepPurchaseOwnerAddress as unknown as {
	handler: (input: Record<string, unknown>) => Promise<Record<string, unknown>>
}
const step = { run: async (_id: string, work: () => unknown) => work() }
const cron = { name: 'inngest/scheduled.timer', data: {} }
const requested = (data: object) => ({
	name: PURCHASE_ADDRESS_SWEEP_REQUESTED_EVENT,
	data,
})
/** Runs the paced posts without waiting for them. */
const run = async (event: object) => {
	let settled = false
	const result = fn.handler({ event, step }).finally(() => {
		settled = true
	})
	result.catch(() => undefined)
	while (!settled) await vi.advanceTimersByTimeAsync(1000)
	return result
}

beforeEach(() => {
	vi.clearAllMocks()
	vi.useFakeTimers()
	mocks.env.AIH_PURCHASE_ADDRESS_SWEEP = 'send'
	mocks.retries.clear()
	for (const key of Object.keys(mocks.marks)) delete mocks.marks[key]
	mocks.exists.mockResolvedValue(0)
	mocks.readCursor.mockResolvedValue(null)
	mocks.deliver.mockResolvedValue({ accepted: 1, rejected: 0 })
	mocks.readPage.mockResolvedValue([
		{
			cursor: { createdAt: '2026-11-02T00:00:00.000Z', purchaseId: 'purch_1' },
			facts: [
				{
					kind: 'purchase',
					reference: 'ai-hero:purchase:purch_1',
					productId: 'product-1',
					ownerUserId: 'user-1',
					email: 'owner@example.test',
					recordedOn: new Map(),
					stillTrue: async () => true,
					eventsFor: async () => [{}],
				},
			],
		},
	])
})

afterEach(() => {
	vi.useRealTimers()
})

describe('sweep purchase owner addresses', () => {
	const range = { since: '2026-11-01', until: '2026-11-03' }

	it.each([undefined, 'dry-run', 'on'])(
		'with the setting at %s the schedule only counts, and a repair by hand still posts',
		async (setting) => {
			mocks.env.AIH_PURCHASE_ADDRESS_SWEEP = setting
			for (const event of [cron, requested({}), requested(range)])
				expect(await run(event)).toMatchObject({
					dryRun: true,
					purchases: 1,
					resolved: 1,
					missing: 0,
					conflict: 0,
					otherOwner: 0,
					duePurchases: 1,
					accepted: 0,
				})
			expect(mocks.deliver).not.toHaveBeenCalled()

			expect(await run(requested({ ...range, apply: true }))).toMatchObject({
				dryRun: false,
				accepted: 1,
			})
		},
	)

	it('with the schedule sending, a request still only counts without apply', async () => {
		expect(await run(requested(range))).toMatchObject({ dryRun: true })
		expect(mocks.deliver).not.toHaveBeenCalled()
	})

	it('refuses to apply without an explicit range', async () => {
		for (const data of [
			{ apply: true },
			{ apply: true, since: '2026-11-01' },
			{ apply: true, until: '2026-11-03' },
		])
			expect(await run(requested(data))).toEqual({
				status: 'skipped',
				reason: 'apply-needs-a-range',
			})
		expect(mocks.readPage).not.toHaveBeenCalled()
		expect(mocks.deliver).not.toHaveBeenCalled()
	})

	it('refuses to apply more than 31 days, and says so', async () => {
		const wide = { since: '2026-08-01', until: '2026-09-02' }
		expect(await run(requested({ ...wide, apply: true }))).toMatchObject({
			reason: 'apply-range-over-31-days',
		})
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'purchase_address_sweep.request_refused',
			expect.objectContaining({
				detail: expect.stringContaining('at most 31 days'),
			}),
		)
		// Only counting is free to look wider.
		expect(await run(requested(wide))).toMatchObject({ dryRun: true })
	})

	it.each([
		[undefined, false],
		['on', true],
	])('with grant events %s, grants included is %s', async (flag, grants) => {
		mocks.env.AIH_ENTITLEMENT_EVENTS_ENABLED = flag
		const [purchase] = await mocks.readPage()
		mocks.readPage.mockResolvedValue([
			{
				...purchase,
				facts: [{ ...purchase.facts[0], kind: 'grant', reference: 'g-1' }],
			},
		])
		expect(await run(cron)).toMatchObject({
			grants,
			accepted: grants ? 1 : 0,
			grantsOff: grants ? 0 : 1,
		})
	})

	it('still logs the completed line, at warn, when a step gives up', async () => {
		mocks.readPage.mockRejectedValue(new Error('database down'))
		await expect(run(cron)).rejects.toThrow('database down')
		expect(mocks.writeCursor).not.toHaveBeenCalled()
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'purchase_address_sweep.completed',
			expect.objectContaining({ status: 'error', retryWaiting: null }),
		)
	})

	it('off stops a repair by hand too', async () => {
		mocks.env.AIH_PURCHASE_ADDRESS_SWEEP = 'off'
		expect(await run(requested({ ...range, apply: true }))).toEqual({
			status: 'skipped',
			reason: 'off',
		})
	})

	it('tries a failed fact first on the next run', async () => {
		mocks.deliver.mockRejectedValueOnce(new Error('timeout'))
		expect(await run(cron)).toMatchObject({ failed: 1, retryWaiting: 1 })
		expect(mocks.writeCursor).toHaveBeenLastCalledWith(null)
		expect(await run(cron)).toMatchObject({
			retried: 1,
			accepted: 1,
			retryWaiting: 0,
		})
	})

	it('goes on past an oversized first purchase instead of finishing', async () => {
		const [purchase] = await mocks.readPage()
		const [fact] = purchase.facts
		mocks.readPage.mockResolvedValue([
			{
				...purchase,
				facts: Array.from({ length: 61 }, (_, n) => ({
					...fact,
					reference: `fact-${n}`,
				})),
			},
		])
		mocks.readPage.mockClear()
		expect(await run(cron)).toMatchObject({
			status: 'finished',
			accepted: 61,
		})
		expect(mocks.readPage).toHaveBeenCalledTimes(2)
	})

	it('a second pass posts nothing it already sent', async () => {
		await run(cron)
		expect(await run(cron)).toMatchObject({ covered: 1, duePurchases: 0 })
		expect(mocks.deliver).toHaveBeenCalledTimes(1)
	})

	it('backpressure ends the run, holds later ones and keeps the place', async () => {
		const after = { createdAt: '2026-11-01T00:00:00.000Z', purchaseId: 'p-0' }
		mocks.readCursor.mockResolvedValue(after)
		mocks.deliver.mockRejectedValue(new mocks.Backpressure())

		expect(await run(cron)).toMatchObject({
			status: 'stopped',
			stopped: 'backpressure',
		})
		expect(mocks.deliver).toHaveBeenCalledTimes(1)
		expect(mocks.writeCursor).toHaveBeenCalledWith(after)
		expect(mocks.set).toHaveBeenCalledWith(expect.any(String), 'held', {
			px: 45 * 60_000,
		})

		mocks.exists.mockResolvedValue(1)
		expect(await run(cron)).toEqual({ status: 'skipped', reason: 'held' })
		expect(mocks.deliver).toHaveBeenCalledTimes(1)
	})

	it('the cron delivers, resumes from its cursor and stores the next one', async () => {
		const after = { createdAt: '2026-11-01T00:00:00.000Z', purchaseId: 'p-0' }
		mocks.readCursor.mockResolvedValue(after)

		expect(await run(cron)).toMatchObject({
			status: 'finished',
			dryRun: false,
			accepted: 1,
		})
		expect(mocks.readPage.mock.calls[0]?.[0]).toMatchObject({ after })
		expect(mocks.writeCursor).toHaveBeenCalledWith(null)
	})

	it('a request only counts unless it says apply, and leaves the cursor alone', async () => {
		const range = { since: '2026-08-01', until: '2026-09-01' }
		expect(await run(requested(range))).toMatchObject({
			dryRun: true,
			duePurchases: 1,
			accepted: 0,
		})
		expect(mocks.deliver).not.toHaveBeenCalled()

		expect(await run(requested({ ...range, apply: true }))).toMatchObject({
			dryRun: false,
			accepted: 1,
		})
		expect(mocks.readPage.mock.calls[1]?.[0]).toMatchObject({
			after: null,
			since: '2026-08-01T00:00:00.000Z',
			until: '2026-09-01T00:00:00.000Z',
		})
		expect(mocks.writeCursor).not.toHaveBeenCalled()
	})

	it('off stops it', async () => {
		mocks.env.AIH_PURCHASE_ADDRESS_SWEEP = 'off'
		expect(await run(cron)).toEqual({ status: 'skipped', reason: 'off' })
		expect(mocks.deliver).not.toHaveBeenCalled()
	})

	it('logs counts only', async () => {
		await run(cron)
		const [, fields] = mocks.log.info.mock.calls[0]!
		expect(JSON.stringify(fields)).not.toMatch(/purch_1|user-1|minted|@/)
	})
})
