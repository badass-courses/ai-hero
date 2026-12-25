import type { ClaimWithoutAccess } from '@/lib/claim-access-repair'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	find: vi.fn(),
	send: vi.fn(),
	mark: vi.fn(),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			users: {
				findFirst: async () => ({ id: 'u1', email: 'pat@example.test' }),
			},
		},
	},
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@/lib/purchase-fields-write', () => ({
	updatePurchaseFields: mocks.mark,
}))
vi.mock('@/lib/claim-access-repair', async (original) => ({
	...(await original<typeof import('@/lib/claim-access-repair')>()),
	findClaimsWithoutAccess: mocks.find,
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (_config: unknown, _trigger: unknown, handler: unknown) =>
			handler,
		send: mocks.send,
	},
}))

import { claimAccessRepair } from './claim-access-repair'

const run = () =>
	(claimAccessRepair as unknown as (input: unknown) => Promise<unknown>)({
		step: { run: (_name: string, work: () => unknown) => work() },
	})
const hoursAgo = (hours: number) =>
	new Date(Date.now() - hours * 3_600_000).toISOString()
const claim = (row: Partial<ClaimWithoutAccess> = {}): ClaimWithoutAccess => ({
	purchaseId: 'p1',
	userId: 'u1',
	productId: 'course',
	productType: 'self-paced',
	redeemedBulkCouponId: null,
	claimedAt: hoursAgo(2),
	sends: 0,
	lastSentAt: null,
	...row,
})
/** What the hourly read finds; each send reads its own place again. */
const found = (...claims: ClaimWithoutAccess[]) =>
	mocks.find.mockImplementation(async (_db, _now, id?: string) =>
		id ? claims.filter((c) => c.purchaseId === id) : claims,
	)

describe('claim access repair', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.stubEnv('AIH_CLAIM_ACCESS_REPAIR_SEND', 'true')
	})
	afterEach(() => {
		vi.unstubAllEnvs()
	})

	it.each([undefined, '', 'false', '1'])(
		'only logs while the setting is %j',
		async (value) => {
			vi.stubEnv('AIH_CLAIM_ACCESS_REPAIR_SEND', value as string)
			found(claim())
			expect(await run()).toMatchObject({ status: 'logged', found: 1, due: 1 })
			expect(mocks.send).not.toHaveBeenCalled()
			expect(mocks.mark).not.toHaveBeenCalled()
			expect(mocks.log.warn).toHaveBeenCalledWith(
				'claim_access.repair.checked',
				{ found: 1, purchaseIds: ['p1'], due: 1, sends: false },
			)
		},
	)

	it('sends a code claim once and records it', async () => {
		found(claim())
		await run()
		expect(mocks.send.mock.calls).toEqual([
			[
				{
					id: 'claim-access-repair:p1:1',
					name: 'commerce/full-price-coupon-redeemed',
					data: {
						purchaseId: 'p1',
						productType: 'self-paced',
						checkoutSessionId: 'coupon-p1',
					},
					user: { id: 'u1', email: 'pat@example.test' },
				},
			],
		])
		expect(mocks.mark).toHaveBeenCalledWith({
			purchaseId: 'p1',
			patch: {
				claimAccessRepair: { sends: 1, lastSentAt: expect.any(String) },
			},
		})
	})

	it('sends a team seat both of its events', async () => {
		found(
			claim({
				redeemedBulkCouponId: 'team',
				sends: 1,
				lastSentAt: hoursAgo(26),
			}),
		)
		await run()
		expect(
			mocks.send.mock.calls.map(([event]) => [event.id, event.name]),
		).toEqual([
			['claim-access-repair:p1:2:seat', 'team-seat-redemption/created'],
			['claim-access-repair:p1:2', 'commerce/full-price-coupon-redeemed'],
		])
	})

	it('waits out the day in which a repeat is dropped', async () => {
		found(claim({ sends: 1, lastSentAt: hoursAgo(24) }))
		expect(await run()).toMatchObject({ found: 1, due: 0 })
		expect(mocks.send).not.toHaveBeenCalled()
	})

	it('stops after two sends and logs an error', async () => {
		found(claim({ sends: 2, lastSentAt: hoursAgo(30) }))
		await run()
		expect(mocks.send).not.toHaveBeenCalled()
		expect(mocks.log.error).toHaveBeenCalledWith('claim_access.repair.stuck', {
			purchaseIds: ['p1'],
		})
	})

	it('sends five, and nothing at all when there are six', async () => {
		const claims = [1, 2, 3, 4, 5, 6].map((n) => claim({ purchaseId: `p${n}` }))
		found(...claims.slice(0, 5))
		await run()
		expect(mocks.send).toHaveBeenCalledTimes(5)
		mocks.send.mockClear()
		found(...claims)
		expect(await run()).toMatchObject({ status: 'held', found: 6 })
		expect(mocks.send).not.toHaveBeenCalled()
		expect(mocks.log.error).toHaveBeenCalledWith(
			'claim_access.repair.too_many',
			expect.objectContaining({ found: 6 }),
		)
	})

	it('sends nothing for a place set up since the list was read', async () => {
		mocks.find.mockImplementation(async (_db, _now, id?: string) =>
			id ? [] : [claim()],
		)
		await run()
		expect(mocks.send).not.toHaveBeenCalled()
		expect(mocks.mark).not.toHaveBeenCalled()
	})
})
