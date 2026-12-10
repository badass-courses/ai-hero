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

import {
	PURCHASE_OWNER_CHANGED_EVENT,
	PURCHASE_REHOME_REQUESTED_EVENT,
} from '@/inngest/events/purchase-owner'
import {
	performPurchaseRehome,
	reconcilePurchaseOwnerFacts,
	rehomePurchaseContactEvent,
} from './rehome-purchase-contact-event'

type Registered = {
	config: { concurrency?: { key?: string; limit?: number } }
	trigger: unknown
	handler: (input: Record<string, unknown>) => Promise<unknown>
}
const routeFn = rehomePurchaseContactEvent as unknown as Registered
const performFn = performPurchaseRehome as unknown as Registered
const reconcileFn = reconcilePurchaseOwnerFacts as unknown as Registered
const step = {
	run: vi.fn(async (_id: string, work: () => unknown) => work()),
	sendEvent: vi.fn(async () => undefined),
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.load.mockResolvedValue({ purchaseId: 'p-1', userId: 'owner' })
	mocks.rehome.mockResolvedValue({
		status: 'written',
		contactIds: ['c-1'],
		summary: { written: [], decisions: [] },
	})
})

describe('routing: every owner-change path funnels into one owner-keyed request', () => {
	it('listens to both transfer paths and the owner-changed event', () => {
		expect(routeFn.trigger).toEqual([
			{ event: PURCHASE_TRANSFERRED_EVENT },
			{ event: PURCHASE_TRANSFERRED_API_EVENT },
			{ event: PURCHASE_OWNER_CHANGED_EVENT },
		])
	})

	it.each([
		PURCHASE_TRANSFERRED_EVENT,
		PURCHASE_TRANSFERRED_API_EVENT,
		PURCHASE_OWNER_CHANGED_EVENT,
	])('%s requests a re-home for the current owner', async (name) => {
		await routeFn.handler({ event: { name, data: { purchaseId: 'p-1' } }, step })

		expect(step.sendEvent).toHaveBeenCalledWith('request re-home', {
			name: PURCHASE_REHOME_REQUESTED_EVENT,
			data: { purchaseId: 'p-1', ownerUserId: 'owner' },
		})
	})

	it('requests nothing for a purchase with no owner', async () => {
		mocks.load.mockResolvedValue({ purchaseId: 'p-1', userId: null })

		const result = await routeFn.handler({
			event: { name: PURCHASE_OWNER_CHANGED_EVENT, data: { purchaseId: 'p-1' } },
			step,
		})

		expect(result).toEqual({ status: 'skipped', reason: 'no-owner' })
		expect(step.sendEvent).not.toHaveBeenCalled()
	})
})

describe('performing the re-home', () => {
	it('is serialised per OWNER, limit 1', () => {
		expect(performFn.config.concurrency).toEqual({ key: 'event.data.ownerUserId', limit: 1 })
		expect(performFn.trigger).toEqual({ event: PURCHASE_REHOME_REQUESTED_EVENT })
	})

	it('re-homes the purchase and syncs once', async () => {
		const result = await performFn.handler({
			event: { data: { purchaseId: 'p-1', ownerUserId: 'owner' } },
			step,
		})

		expect(mocks.load).toHaveBeenCalledWith(expect.anything(), 'p-1')
		expect(result).toEqual({ status: 'written', contactIds: ['c-1'] })
		expect(mocks.sync).toHaveBeenCalledTimes(1)
	})

	it('hands off instead of writing when the purchase now belongs to someone else', async () => {
		mocks.load.mockResolvedValue({ purchaseId: 'p-1', userId: 'owner-b' })

		const result = await performFn.handler({
			event: { data: { purchaseId: 'p-1', ownerUserId: 'owner-a' } },
			step,
		})

		expect(mocks.rehome).not.toHaveBeenCalled()
		expect(mocks.sync).not.toHaveBeenCalled()
		expect(step.sendEvent).toHaveBeenCalledWith('request re-home for current owner', {
			name: PURCHASE_REHOME_REQUESTED_EVENT,
			data: { purchaseId: 'p-1', ownerUserId: 'owner-b' },
		})
		expect(result).toEqual({ status: 'forwarded' })
	})

	it('a second run that finds the record already there writes and syncs nothing', async () => {
		mocks.rehome.mockResolvedValue({ status: 'skipped', reason: 'already-recorded' })

		const result = await performFn.handler({
			event: { data: { purchaseId: 'p-1', ownerUserId: 'owner' } },
			step,
		})

		expect(result).toEqual({ status: 'skipped', reason: 'already-recorded' })
		expect(mocks.sync).not.toHaveBeenCalled()
	})
})

describe('reconciler', () => {
	it('requests a re-home per miss, keyed on each purchase and its owner', async () => {
		mocks.select.mockResolvedValue([
			{ purchaseId: 'p-1', ownerUserId: 'u-1' },
			{ purchaseId: 'p-2', ownerUserId: 'u-2' },
		])

		const result = await reconcileFn.handler({ step })

		expect(result).toEqual({ checked: 2, requested: 2 })
		expect(step.sendEvent).toHaveBeenCalledWith('request re-homes', [
			{ name: PURCHASE_REHOME_REQUESTED_EVENT, data: { purchaseId: 'p-1', ownerUserId: 'u-1' } },
			{ name: PURCHASE_REHOME_REQUESTED_EVENT, data: { purchaseId: 'p-2', ownerUserId: 'u-2' } },
		])
		expect(mocks.rehome).not.toHaveBeenCalled()
	})

	it('spends nothing when nothing is missing', async () => {
		mocks.select.mockResolvedValue([])

		const result = await reconcileFn.handler({ step })

		expect(result).toEqual({ checked: 0, requested: 0 })
		expect(step.sendEvent).not.toHaveBeenCalled()
		expect(mocks.log.warn).not.toHaveBeenCalled()
	})

	it('warns when the batch reaches the limit', async () => {
		mocks.select.mockResolvedValue(
			['p-1', 'p-2', 'p-3'].map((purchaseId) => ({ purchaseId, ownerUserId: 'u' })),
		)

		await reconcileFn.handler({ step })

		expect(mocks.log.warn).toHaveBeenCalledWith(
			'contact_event.purchase_rehome_batch_saturated',
			{ found: 3, limit: 3 },
		)
	})
})
