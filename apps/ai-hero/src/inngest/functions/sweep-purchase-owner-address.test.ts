import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	env: {
		DROVR_SHADOW_INGEST_URL: 'https://drovr.test/events',
		AIH_PURCHASE_ADDRESS_SWEEP: undefined as string | undefined,
	},
	readPage: vi.fn(),
	readCursor: vi.fn(),
	writeCursor: vi.fn(),
	deliver: vi.fn(),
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
	redis: { hmget: async () => null, hset: async () => 1 },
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
	mocks.env.AIH_PURCHASE_ADDRESS_SWEEP = undefined
	mocks.readCursor.mockResolvedValue(null)
	mocks.deliver.mockResolvedValue({ accepted: 1, rejected: 0 })
	mocks.readPage.mockResolvedValue([
		{
			cursor: { createdAt: '2026-11-02T00:00:00.000Z', purchaseId: 'purch_1' },
			facts: [
				{
					kind: 'purchase',
					reference: 'ai-hero:purchase:purch_1',
					ownerUserId: 'user-1',
					email: 'owner@example.test',
					holders: new Set(),
					eventsFor: async () => [{}],
				},
			],
		},
	])
})

describe('sweep purchase owner addresses', () => {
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

	it('dry-run and off win over everything', async () => {
		mocks.env.AIH_PURCHASE_ADDRESS_SWEEP = 'dry-run'
		expect(await run(requested({ apply: true }))).toMatchObject({ dryRun: true })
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
