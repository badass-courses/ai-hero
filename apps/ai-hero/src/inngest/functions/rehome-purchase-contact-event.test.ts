import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	createFunction: vi.fn((config: unknown, trigger: unknown, handler: unknown) => ({
		config,
		trigger,
		handler,
	})),
	load: vi.fn(),
	rehome: vi.fn(),
	sync: vi.fn(),
	select: vi.fn(),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/inngest/inngest.server', () => ({
	inngest: { createFunction: mocks.createFunction },
}))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/lib/subscriber-marketing/purchase-owner-misses', () => ({
	findPurchasesMissingOwnerFact: mocks.select,
	REHOME_RECONCILE_LIMIT: 3,
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {},
}))
vi.mock('@/lib/subscriber-marketing/buyer-profile-sync', () => ({
	requestBuyerProfileSync: mocks.sync,
}))
vi.mock('@/lib/subscriber-marketing/purchase-owner-rehome-source', () => ({
	loadPurchaseOwnerSource: mocks.load,
}))
vi.mock('@/lib/subscriber-marketing/purchase-owner-rehome', () => ({
	rehomePurchaseRecordedToOwner: mocks.rehome,
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))

import {
	PURCHASE_TRANSFERRED_API_EVENT,
	PURCHASE_TRANSFERRED_EVENT,
} from '@coursebuilder/core/events/purchase-transfer'

import { PURCHASE_OWNER_CHANGED_EVENT } from '@/inngest/events/purchase-owner'
import {
	reconcilePurchaseOwnerFacts,
	rehomePurchaseContactEvent,
} from './rehome-purchase-contact-event'

type Registered = {
	trigger: unknown
	handler: (input: Record<string, unknown>) => Promise<unknown>
}
const rehomeFn = rehomePurchaseContactEvent as unknown as Registered
const reconcileFn = reconcilePurchaseOwnerFacts as unknown as Registered
const step = { run: vi.fn(async (_id: string, work: () => unknown) => work()) }

beforeEach(() => {
	vi.clearAllMocks()
	mocks.load.mockResolvedValue({ purchaseId: 'p-1', userId: 'owner' })
	mocks.rehome.mockResolvedValue({
		status: 'written',
		contactIds: ['c-1'],
		summary: { written: [], decisions: [] },
	})
})

describe('re-home trigger coverage', () => {
	it('listens to both transfer paths and the owner-changed event', () => {
		// support-complete and purchase-transfer-actions send the first; the API
		// transfer sends the second; the adapter wrapper and scripts send the third.
		expect(rehomeFn.trigger).toEqual([
			{ event: PURCHASE_TRANSFERRED_EVENT },
			{ event: PURCHASE_TRANSFERRED_API_EVENT },
			{ event: PURCHASE_OWNER_CHANGED_EVENT },
		])
	})

	it.each([
		PURCHASE_TRANSFERRED_EVENT,
		PURCHASE_TRANSFERRED_API_EVENT,
		PURCHASE_OWNER_CHANGED_EVENT,
	])('%s re-homes the purchase to its current owner', async (name) => {
		const result = await rehomeFn.handler({
			event: { name, data: { purchaseId: 'p-1' } },
			step,
		})

		expect(mocks.load).toHaveBeenCalledWith(expect.anything(), 'p-1')
		expect(mocks.rehome).toHaveBeenCalledWith(
			expect.objectContaining({ source: { purchaseId: 'p-1', userId: 'owner' } }),
		)
		expect(result).toEqual({ status: 'written', contactIds: ['c-1'] })
		expect(mocks.sync).toHaveBeenCalledTimes(1)
	})

	it('a second run that finds the record already there writes and syncs nothing', async () => {
		mocks.rehome.mockResolvedValue({ status: 'skipped', reason: 'already-recorded' })

		const result = await rehomeFn.handler({
			event: { name: PURCHASE_OWNER_CHANGED_EVENT, data: { purchaseId: 'p-1' } },
			step,
		})

		expect(result).toEqual({ status: 'skipped', reason: 'already-recorded' })
		expect(mocks.sync).not.toHaveBeenCalled()
	})
})

describe('reconciler', () => {
	it('warns when the batch reaches the limit', async () => {
		mocks.select.mockResolvedValue(['p-1', 'p-2', 'p-3'])

		await reconcileFn.handler({ step })

		expect(mocks.log.warn).toHaveBeenCalledWith(
			'contact_event.purchase_rehome_batch_saturated',
			{ found: 3, limit: 3 },
		)
	})

	it('spends no step on purchases that are fine', async () => {
		mocks.select.mockResolvedValue([])

		const result = await reconcileFn.handler({ step })

		expect(result).toEqual({ checked: 0, written: 0 })
		expect(mocks.rehome).not.toHaveBeenCalled()
		expect(step.run).toHaveBeenCalledTimes(1)
	})

	it('re-homes each recent purchase and warns about the ones it had to repair', async () => {
		mocks.select.mockResolvedValue(['p-1', 'p-2'])
		mocks.rehome
			.mockResolvedValueOnce({ status: 'skipped', reason: 'already-recorded' })
			.mockResolvedValueOnce({
				status: 'written',
				contactIds: ['c-9'],
				summary: { written: [], decisions: [] },
			})

		const result = await reconcileFn.handler({ step })

		expect(result).toEqual({ checked: 2, written: 1 })
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'contact_event.purchase_rehome_reconciled',
			expect.objectContaining({ purchaseIds: ['p-2'] }),
		)
	})

	it('is quiet when nothing needed repair', async () => {
		mocks.select.mockResolvedValue(['p-1'])
		mocks.rehome.mockResolvedValue({ status: 'skipped', reason: 'already-recorded' })

		await reconcileFn.handler({ step })

		expect(mocks.log.warn).not.toHaveBeenCalled()
	})
})
