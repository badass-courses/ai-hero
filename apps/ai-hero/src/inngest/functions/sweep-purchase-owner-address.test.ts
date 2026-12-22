import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	Backpressure: class extends Error {
		retryAfterMs = undefined
	},
	env: {
		DROVR_SHADOW_INGEST_URL: 'https://drovr.test/events',
		AIH_PURCHASE_ADDRESS_SWEEP: undefined as string | undefined,
	},
	readPage: vi.fn(),
	readCursor: vi.fn(),
	writeCursor: vi.fn(),
	deliver: vi.fn(),
	marks: {} as Record<string, string>,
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
const run = (event: object) => fn.handler({ event, step })

beforeEach(() => {
	vi.clearAllMocks()
	vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 })
	mocks.env.AIH_PURCHASE_ADDRESS_SWEEP = 'send'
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
					recordedOn: new Set(),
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
	it.each([undefined, 'dry-run', 'on'])(
		'with the setting at %s it only counts, even when asked to apply',
		async (setting) => {
			mocks.env.AIH_PURCHASE_ADDRESS_SWEEP = setting
			for (const event of [cron, requested({ apply: true })])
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
		},
	)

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
			px: 15 * 60_000,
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
