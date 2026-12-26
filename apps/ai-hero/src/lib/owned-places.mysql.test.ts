import { randomUUID } from 'node:crypto'
import * as schema from '@/db/schema'
import { drizzle } from 'drizzle-orm/mysql2'
import type { Pool } from 'mysql2/promise'
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'

import { createCouponFixturePool } from './coupon-batches/mysql-fixture'

const state = vi.hoisted(() => ({ db: undefined as any, error: vi.fn() }))
vi.mock('@/db', () => ({
	get db() {
		return state.db
	},
}))
vi.mock('@/server/logger', () => ({ log: { error: state.error } }))

import { loadOwnedPlaces, reportAlreadyOwnedSale } from './owned-places'

const uri = process.env.AIH_COUPON_CLAIM_MYSQL_URL
const suite = uri ? describe : describe.skip

const COURSE = 'product-course'
type Purchase = typeof schema.purchases.$inferInsert

suite('places somebody already has, real MySQL', () => {
	let pool: Pool
	let userId: string

	beforeAll(() => {
		const url = new URL(uri!)
		if (
			url.hostname !== '127.0.0.1' ||
			!/^\/coupon_claim.*test$/.test(url.pathname)
		)
			throw new Error('unsafe-owned-places-mysql-test-url')
		pool = createCouponFixturePool(uri!)
		state.db = drizzle(pool, { schema, mode: 'planetscale' })
	})
	afterAll(async () => {
		await pool?.end()
	})
	beforeEach(() => {
		userId = `user-${randomUUID()}`
		state.error.mockReset()
		state.error.mockResolvedValue(undefined)
	})

	async function buy(minute: number, more: Partial<Purchase> = {}) {
		const purchase = {
			id: `purchase-${randomUUID()}`,
			userId,
			productId: COURSE,
			status: 'Valid',
			totalAmount: '299',
			createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
			...more,
		}
		await state.db.insert(schema.purchases).values(purchase)
		return purchase
	}
	const report = (
		purchase: Awaited<ReturnType<typeof buy>>,
		productType = 'self-paced',
	) =>
		reportAlreadyOwnedSale({
			// A saved step gives dates back as text.
			purchase: { ...purchase, createdAt: purchase.createdAt.toISOString() },
			productType,
			checkoutSessionId: 'cs_test',
		})

	it('reads live purchases of the one product', async () => {
		const mine = await buy(0)
		const team = await buy(1, { bulkCouponId: 'team' })
		await buy(2, { status: 'Refunded' })
		await buy(3, { productId: 'product-other' })
		await buy(4, { userId: 'somebody-else' })
		const places = await loadOwnedPlaces(userId, COURSE)
		expect(places).toHaveLength(2)
		expect(places).toEqual(
			expect.arrayContaining([
				{ id: mine.id, status: 'Valid', bulk: false },
				{ id: team.id, status: 'Valid', bulk: true },
			]),
		)
	})

	it.each([
		['a second payment', {}, {}],
		[
			'one after a team seat',
			{ totalAmount: '0', redeemedBulkCouponId: 't' },
			{},
		],
		[
			'a second regional place',
			{ status: 'Restricted' },
			{ status: 'Restricted' },
		],
	])('reports %s, by ids only', async (_, first, second) => {
		const earlier = await buy(0, first)
		const later = await buy(5, second)
		expect(await report(earlier)).toEqual({ reported: false })
		expect(await report(later)).toEqual({ reported: true })
		expect(state.error.mock.calls).toEqual([
			[
				'checkout.already_owned',
				{
					purchaseId: later.id,
					earlierPurchaseIds: [earlier.id],
					userId,
					productId: COURSE,
					checkoutSessionId: 'cs_test',
				},
			],
		])
	})

	it('reports one of two payments saved at the same moment', async () => {
		const both = [await buy(0), await buy(0)]
		const reported = await Promise.all(both.map((one) => report(one)))
		expect(reported.filter((one) => one.reported)).toHaveLength(1)
	})

	it.each([
		['refunded', { status: 'Refunded' }],
		['moved away', { status: 'Transferred' }],
		['for a team', { bulkCouponId: 'team' }],
		['of another product', { productId: 'product-other' }],
		["somebody else's", { userId: 'somebody-else' }],
	])('stays quiet when the earlier purchase was %s', async (_, first) => {
		await buy(0, first)
		expect(await report(await buy(5))).toEqual({ reported: false })
		expect(state.error).not.toHaveBeenCalled()
	})

	it('never fails the purchase it is asked about', async () => {
		await buy(0)
		const later = await buy(5)
		const { db } = state
		state.db = undefined
		try {
			expect(await report(later)).toEqual({ reported: false })
			expect(await loadOwnedPlaces(userId, COURSE)).toEqual([])
		} finally {
			state.db = db
		}
		expect(state.error.mock.calls.map(([event]) => event)).toEqual([
			'checkout.already_owned_check_failed',
			'checkout.owned_places_unreadable',
		])
	})

	it.each([
		['a free place', { totalAmount: '0' }, 'self-paced'],
		['team seats', { bulkCouponId: 'team' }, 'self-paced'],
		['a membership', {}, 'membership'],
	])('stays quiet for %s', async (_, second, type) => {
		await buy(0)
		expect(await report(await buy(5, second), type)).toEqual({
			reported: false,
		})
	})

	it.each([
		['full access', 'Valid', false],
		['still regional', 'Restricted', true],
	])(
		'knows a lifted regional limit from a second place (%s)',
		async (_, status, reported) => {
			const regional = await buy(0, { status: 'Restricted' })
			expect(
				await report(await buy(5, { status, upgradedFromId: regional.id })),
			).toEqual({ reported })
		},
	)
})
