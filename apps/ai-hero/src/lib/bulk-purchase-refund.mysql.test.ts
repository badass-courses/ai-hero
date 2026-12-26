import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import type { MySqlDatabase } from 'drizzle-orm/mysql-core'
import { drizzle } from 'drizzle-orm/mysql2'
import mysql, { type Pool } from 'mysql2/promise'
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'

import { mysqlTable } from '@/db/mysql-table'
import { preserveQueryResultShape } from '@/db/mysql-query-client'
import * as schema from '@/db/schema'

import { DrizzleAdapter } from '@coursebuilder/adapter-drizzle'

// Orders, redemptions, the refund and its locks all run for real. Only the
// Stripe seat count, Discord, caches and logging are stubbed.
const state = vi.hoisted(() => ({
	database: undefined as unknown,
	log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock('@/db', () => ({
	get db() {
		return state.database
	},
}))
vi.mock('@/server/logger', () => ({ log: state.log }))
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }))
vi.mock('@/server/session-access-runtime', () => ({
	bustSessionAccessForUser: vi.fn(),
}))
vi.mock('@/lib/discord-query', () => ({ getDiscordAccount: async () => null }))
vi.mock('@/lib/discord-utils', () => ({ removeDiscordRole: vi.fn() }))

import { refundBulkPurchaseEntitlements } from './bulk-purchase-refund'
import {
	crashCourseAlumniCreditId,
	endCrashCourseSeatAlumniCredit,
} from './crash-course-seat-alumni-credit'

// A database prepared by `scripts/test-mysql.sh schema <db>`.
const uri = process.env.AIH_BULK_REFUND_MYSQL_URL
const suite = uri ? describe : describe.skip

function assertLoopbackTestDatabase(raw: string): string {
	const url = new URL(raw)
	if (
		url.protocol !== 'mysql:' ||
		!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
		!/refund.*test/.test(url.pathname)
	)
		throw new Error('unsafe-bulk-refund-mysql-test-url')
	return raw
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Any product: the credit tests cover the cohort-only rules.
const PRODUCT = `product-${randomUUID().slice(0, 8)}`

suite('team refund on a shared bulk coupon, real MySQL', () => {
	let pool: Pool
	let db: MySqlDatabase<any, any, typeof schema>
	let adapter: ReturnType<typeof DrizzleAdapter>
	let run: string
	const id = (name: string) => `${name}-${run}`
	const bought = new Map<string, number>()
	const readSeats = vi.fn()

	beforeAll(async () => {
		pool = preserveQueryResultShape(
			mysql.createPool({
				uri: assertLoopbackTestDatabase(uri!),
				connectionLimit: 6,
				timezone: 'Z',
			}),
		)
		const getConnection = pool.getConnection.bind(pool)
		pool.getConnection = async () =>
			preserveQueryResultShape(await getConnection())
		db = drizzle(pool, { schema, mode: 'planetscale' }) as any
		state.database = db
		adapter = DrizzleAdapter(db as any, mysqlTable)
		await db.insert(schema.products).values({
			id: PRODUCT,
			name: 'Synthetic Team Course',
			type: 'self-paced',
			status: 1,
			fields: { slug: PRODUCT },
		})
	})
	afterAll(async () => {
		await pool?.end()
	})

	beforeEach(async () => {
		vi.clearAllMocks()
		run = randomUUID().slice(0, 8)
		bought.clear()
		// Stands in for the order's Stripe line, found by its checkout session.
		readSeats.mockImplementation(async ({ orderIdentifier }) => ({
			seats: bought.get(orderIdentifier)!,
		}))
		await db
			.insert(schema.users)
			.values({ id: id('buyer'), email: `${id('buyer')}@example.test` })
		await db
			.insert(schema.organization)
			.values({ id: id('org'), name: 'Synthetic Team' })
	})

	async function buy(seats: number, name: string) {
		const checkoutSessionId = `cs_${id(name)}`
		bought.set(checkoutSessionId, seats)
		return adapter.createMerchantChargeAndPurchase({
			userId: id('buyer'),
			productId: PRODUCT,
			stripeChargeId: `ch_${id(name)}`,
			stripeChargeAmount: seats * 10_000,
			quantity: seats,
			bulk: true,
			merchantAccountId: 'merchant',
			merchantProductId: 'merchant-product',
			merchantCustomerId: 'merchant-customer',
			checkoutSessionId,
			organizationId: id('org'),
			appliedPPPStripeCouponId: undefined,
			upgradedFromPurchaseId: undefined,
			usedCouponId: undefined,
		})
	}

	/** Claim a seat as Course Builder does, then add what fulfilment adds. */
	async function claim(couponId: string, n: number) {
		const redemption = await adapter.redeemFullPriceCoupon({
			couponId,
			email: `${id(`seat${n}`)}@example.test`,
			productIds: [PRODUCT],
			redeemingProductId: PRODUCT,
		})
		const seat = redemption?.purchase
		if (!seat?.userId) return null
		const membershipId = id(`member${n}`)
		await db.insert(schema.organizationMemberships).values({
			id: membershipId,
			organizationId: id('org'),
			userId: seat.userId,
			invitedById: id('buyer'),
		})
		await db.insert(schema.entitlements).values({
			id: id(`grant${n}`),
			userId: seat.userId,
			organizationId: id('org'),
			organizationMembershipId: membershipId,
			entitlementType: 'content',
			sourceType: 'PURCHASE',
			sourceId: seat.id,
		})
		// A known claim order: seat 1 is the oldest.
		await db
			.update(schema.purchases)
			.set({ createdAt: new Date(Date.UTC(2026, 0, n)) })
			.where(eq(schema.purchases.id, seat.id))
		return { id: seat.id, userId: seat.userId, membershipId }
	}
	/** Claims on a one-seat coupon used to be recorded under couponId. */
	const asRecordedBefore = (seat: { id: string }, couponId: string) =>
		db
			.update(schema.purchases)
			.set({ couponId, redeemedBulkCouponId: null })
			.where(eq(schema.purchases.id, seat.id))
	async function claimMany(couponId: string, count: number) {
		const seats = []
		for (let n = 1; n <= count; n++) {
			const seat = await claim(couponId, n)
			if (!seat) throw new Error(`Fixture seat ${n} was not claimed`)
			seats.push(seat)
		}
		return seats
	}
	/** Commerce marks the purchase first; the refund event follows. */
	async function refund(purchase: { id: string }) {
		await db
			.update(schema.purchases)
			.set({ status: 'Refunded' })
			.where(eq(schema.purchases.id, purchase.id))
		return deliver(purchase)
	}
	const deliver = async (purchase: { id: string }) =>
		refundBulkPurchaseEntitlements(
			await db.query.purchases.findFirst({
				where: eq(schema.purchases.id, purchase.id),
			}),
			{ readSeats },
		)
	const readCoupon = async (couponId: string) => {
		const row = await db.query.coupon.findFirst({
			where: eq(schema.coupon.id, couponId),
		})
		return {
			maxUses: row!.maxUses,
			usedCount: row!.usedCount,
			status: row!.status,
		}
	}
	/** Seats whose purchase, entitlement and membership are all still live. */
	async function live(seats: { id: string; membershipId: string }[]) {
		const ids = seats.map((seat) => seat.id)
		const [purchases, grants, members] = await Promise.all([
			db.query.purchases.findMany({
				where: inArray(schema.purchases.id, ids),
			}),
			db.query.entitlements.findMany({
				where: inArray(schema.entitlements.sourceId, ids),
			}),
			db.query.organizationMemberships.findMany({
				where: inArray(
					schema.organizationMemberships.id,
					seats.map((seat) => seat.membershipId),
				),
			}),
		])
		const index = (match: (seat: (typeof seats)[number]) => boolean) =>
			seats.flatMap((seat, n) => (match(seat) ? [n + 1] : []))
		return {
			purchases: index((seat) =>
				purchases.some((row) => row.id === seat.id && row.status === 'Valid'),
			),
			entitlements: index((seat) =>
				grants.some((row) => row.sourceId === seat.id && !row.deletedAt),
			),
			memberships: index((seat) =>
				members.some((row) => row.id === seat.membershipId),
			),
		}
	}
	const only = (...seats: number[]) => ({
		purchases: seats,
		entitlements: seats,
		memberships: seats,
	})

	it('10 + 1 seats, refund the 10: the oldest seat stays and the cap is 1', async () => {
		const ten = await buy(10, 'ten')
		const one = await buy(1, 'one')
		const couponId = ten.bulkCouponId!
		expect(one.bulkCouponId).toBe(couponId)
		const seats = await claimMany(couponId, 11)
		expect(await readCoupon(couponId)).toMatchObject({
			maxUses: 11,
			usedCount: 11,
		})

		const result = await refund(ten)

		expect(await live(seats)).toEqual(only(1))
		expect(await readCoupon(couponId)).toEqual({
			maxUses: 1,
			usedCount: 1,
			status: 1,
		})
		expect(result).toMatchObject({ success: true, couponRevoked: false })
		// The refund workflow records drovr revokes for exactly these purchases.
		expect(
			result.affectedUsers.map(({ purchaseId }) => purchaseId).sort(),
		).toEqual([ten.id, ...seats.slice(1).map((seat) => seat.id)].sort())
		const survivor = await db.query.purchases.findFirst({
			where: eq(schema.purchases.id, one.id),
		})
		expect(survivor!.status).toBe('Valid')
		expect(await claim(couponId, 12)).toBeNull()
	})

	it('takes the seats off once across simultaneous deliveries and a later retry', async () => {
		const ten = await buy(10, 'ten')
		await buy(5, 'five')
		const couponId = ten.bulkCouponId!
		const seats = await claimMany(couponId, 7)
		await db
			.update(schema.purchases)
			.set({ status: 'Refunded' })
			.where(eq(schema.purchases.id, ten.id))

		const results = await Promise.all([deliver(ten), deliver(ten)])
		results.push(await deliver(ten))

		expect(await readCoupon(couponId)).toMatchObject({
			maxUses: 5,
			usedCount: 5,
		})
		expect(await live(seats)).toEqual(only(1, 2, 3, 4, 5))
		// Every delivery hands the ended seats to the follow-up work.
		for (const result of results)
			expect(result.affectedUsers).toHaveLength(3)
	})

	it('ends no seat while the lower cap still covers them all', async () => {
		const ten = await buy(10, 'ten')
		const one = await buy(1, 'one')
		const seats = await claimMany(ten.bulkCouponId!, 3)
		await refund(one)
		expect(await live(seats)).toEqual(only(1, 2, 3))
		expect(await readCoupon(ten.bulkCouponId!)).toEqual({
			maxUses: 10,
			usedCount: 3,
			status: 1,
		})
	})

	it('lets seats bought after the refund be claimed', async () => {
		const ten = await buy(10, 'ten')
		await buy(1, 'one')
		const couponId = ten.bulkCouponId!
		await claimMany(couponId, 11)
		await refund(ten)
		await buy(2, 'two')
		expect(await claim(couponId, 12)).not.toBeNull()
		expect(await claim(couponId, 13)).not.toBeNull()
		expect(await claim(couponId, 14)).toBeNull()
	})

	it.each(['now', 'before'])(
		'counts a seat claimed while the cap was still 1, recorded as %s',
		async (recorded) => {
			const first = await buy(2, 'first')
			const couponId = first.bulkCouponId!
			await db
				.update(schema.coupon)
				.set({ maxUses: 1 })
				.where(eq(schema.coupon.id, couponId))
			const early = await claim(couponId, 1)
			if (recorded === 'before') await asRecordedBefore(early!, couponId)
			const ten = await buy(10, 'ten')
			const late = await claim(couponId, 2)
			await refund(ten)
			expect(await live([early!, late!])).toEqual(only(1))
			expect(await readCoupon(couponId)).toMatchObject({
				maxUses: 1,
				usedCount: 1,
			})
		},
	)

	it('never leaves more live seats than the cap when a claim races the refund', async () => {
		const ten = await buy(10, 'ten')
		await buy(2, 'two')
		const couponId = ten.bulkCouponId!
		const seats = await claimMany(couponId, 2)
		const [, late] = await Promise.all([refund(ten), claim(couponId, 3)])
		// The claim's fulfilment can write its rows after the refund ended the
		// seat. The refund's second event, or a retry, ends those too.
		await deliver(ten)
		expect(await live(late ? [...seats, late] : seats)).toEqual(only(1, 2))
		expect(await readCoupon(couponId)).toMatchObject({
			maxUses: 2,
			usedCount: 2,
		})
	})

	it('ends every row of a seat whose claim commits while the refund waits', async () => {
		const ten = await buy(10, 'ten')
		await buy(1, 'one')
		const couponId = ten.bulkCouponId!
		const [first] = await claimMany(couponId, 1)
		const late = {
			id: id('late'),
			userId: id('late-user'),
			membershipId: id('late-member'),
		}
		await db
			.insert(schema.users)
			.values({ id: late.userId, email: `${late.userId}@example.test` })

		let refunding: ReturnType<typeof refund> | undefined
		let settled = false
		await db.transaction(async (tx) => {
			// The claim's own order: take a use of the coupon, then add the seat.
			await tx
				.update(schema.coupon)
				.set({ usedCount: 2 })
				.where(eq(schema.coupon.id, couponId))
			await tx.insert(schema.purchases).values({
				id: late.id,
				userId: late.userId,
				productId: PRODUCT,
				organizationId: id('org'),
				redeemedBulkCouponId: couponId,
				totalAmount: '0',
			})
			await tx.insert(schema.organizationMemberships).values({
				id: late.membershipId,
				organizationId: id('org'),
				userId: late.userId,
				invitedById: id('buyer'),
			})
			await tx.insert(schema.entitlements).values({
				id: id('late-grant'),
				userId: late.userId,
				organizationId: id('org'),
				organizationMembershipId: late.membershipId,
				entitlementType: 'content',
				sourceType: 'PURCHASE',
				sourceId: late.id,
			})
			refunding = refund(ten).finally(() => (settled = true))
			await wait(300)
			expect(settled).toBe(false)
		})
		expect(await refunding).toMatchObject({ success: true })

		expect(await live([first!, late])).toEqual(only(1))
		expect(await readCoupon(couponId)).toMatchObject({
			maxUses: 1,
			usedCount: 1,
		})
	})

	it('the next delivery ends access that fulfilment wrote after the seat ended', async () => {
		const ten = await buy(10, 'ten')
		await buy(1, 'one')
		const seats = await claimMany(ten.bulkCouponId!, 2)
		await refund(ten)
		const ended = seats[1]!
		await db.insert(schema.entitlements).values({
			id: id('late-grant'),
			userId: ended.userId,
			organizationId: id('org'),
			organizationMembershipId: ended.membershipId,
			entitlementType: 'content',
			sourceType: 'PURCHASE',
			sourceId: ended.id,
		})
		expect((await live(seats)).entitlements).toEqual([1, 2])
		await deliver(ten)
		expect(await live(seats)).toEqual(only(1))
	})

	it.each(['now', 'before'])(
		'cleans up a seat claimed after a partial refund left the cap at 1, recorded as %s',
		async (recorded) => {
			const ten = await buy(10, 'ten')
			const one = await buy(1, 'one')
			const couponId = ten.bulkCouponId!
			await refund(ten)
			expect(await readCoupon(couponId)).toMatchObject({
				maxUses: 1,
				usedCount: 0,
			})
			const seat = await claim(couponId, 1)
			if (recorded === 'before') await asRecordedBefore(seat!, couponId)

			const result = await refund(one)

			expect(await live([seat!])).toEqual(only())
			expect((await readCoupon(couponId)).status).toBe(0)
			expect(result).toMatchObject({ success: true, couponRevoked: true })
			expect(result.affectedUsers.map(({ purchaseId }) => purchaseId)).toEqual([
				one.id,
				seat!.id,
			])
		},
	)

	it('a retry finishes the cleanup when a run dies right after the release commits', async () => {
		const ten = await buy(10, 'ten')
		await buy(1, 'one')
		const couponId = ten.bulkCouponId!
		const seats = await claimMany(couponId, 3)
		state.log.info.mockImplementation(async (event: string) => {
			if (event === 'bulk_refund.shared_coupon_seats_released')
				throw new Error('run died')
		})
		const died = await refund(ten)
		state.log.info.mockReset()
		expect(died).toMatchObject({ success: false })
		expect(await live(seats)).toEqual({
			purchases: [1],
			entitlements: [1],
			memberships: [1, 2, 3],
		})

		const retried = await deliver(ten)

		expect(retried).toMatchObject({ success: true })
		expect(retried.affectedUsers).toHaveLength(3)
		expect(await live(seats)).toEqual(only(1))
		expect(await readCoupon(couponId)).toMatchObject({
			maxUses: 1,
			usedCount: 1,
		})
	})

	it('uses the coupon organization when the refunded order recorded none', async () => {
		const ten = await buy(10, 'ten')
		await buy(1, 'one')
		const seats = await claimMany(ten.bulkCouponId!, 2)
		await db
			.update(schema.purchases)
			.set({ organizationId: null })
			.where(eq(schema.purchases.id, ten.id))
		await refund(ten)
		expect(await live(seats)).toEqual(only(1))
	})

	it.each(['owner', 'billing_admin'])(
		'keeps a team %s in the team when their own seat ends',
		async (name) => {
			const ten = await buy(10, 'ten')
			await buy(1, 'one')
			const seats = await claimMany(ten.bulkCouponId!, 3)
			await db
				.insert(schema.roles)
				.values({ id: id('role'), name, organizationId: id('org') })
			await db.insert(schema.organizationMembershipRoles).values({
				organizationMembershipId: seats[2]!.membershipId,
				roleId: id('role'),
				organizationId: id('org'),
			})
			await refund(ten)
			expect(await live(seats)).toEqual({
				purchases: [1],
				entitlements: [1],
				memberships: [1, 3],
			})
		},
	)

	it('keeps the credit when a cohort purchase commits while the credit is checked', async () => {
		const userId = id('credit-user')
		const creditId = crashCourseAlumniCreditId(userId)
		const creditDeletedAt = async () =>
			(await db.query.entitlements.findFirst({
				where: eq(schema.entitlements.id, creditId),
			}))!.deletedAt
		await db.insert(schema.entitlements).values({
			id: creditId,
			userId,
			organizationId: id('org'),
			organizationMembershipId: id('credit-member'),
			entitlementType: 'credit',
			sourceType: 'COUPON',
			sourceId: 'coupon_f5bae',
		})
		let ending: ReturnType<typeof endCrashCourseSeatAlumniCredit> | undefined
		await db.transaction(async (tx) => {
			await tx.insert(schema.purchases).values({
				id: id('cohort'),
				userId,
				productId: 'product-pqkk5',
				totalAmount: '200',
				status: 'Valid',
			})
			ending = endCrashCourseSeatAlumniCredit(db as any, userId)
			await wait(300)
		})
		expect(await ending).toEqual({ status: 'kept', creditId })
		expect(await creditDeletedAt()).toBeNull()

		await db
			.update(schema.purchases)
			.set({ status: 'Refunded' })
			.where(eq(schema.purchases.id, id('cohort')))
		expect(await endCrashCourseSeatAlumniCredit(db as any, userId)).toEqual({
			status: 'ended',
			creditId,
		})
		expect(await creditDeletedAt()).toBeInstanceOf(Date)
	})

	it.each([
		['the seat count is unknown', { hold: 'order_not_found' }],
		['the cap would reach zero, which means unlimited', { seats: 11 }],
	])('holds the refund for review when %s', async (_name, quantity) => {
		const ten = await buy(10, 'ten')
		await buy(1, 'one')
		const couponId = ten.bulkCouponId!
		const seats = await claimMany(couponId, 2)
		readSeats.mockResolvedValue(quantity)
		expect(await refund(ten)).toMatchObject({
			success: true,
			heldForReview: expect.any(String),
		})
		expect(await live(seats)).toEqual(only(1, 2))
		expect(await readCoupon(couponId)).toMatchObject({
			maxUses: 11,
			usedCount: 2,
		})
		expect(state.log.error).toHaveBeenCalledWith(
			'bulk_refund.held_for_review',
			{
				originalPurchaseId: ten.id,
				bulkCouponId: couponId,
				reason: expect.any(String),
			},
		)
	})

	it('a Stripe outage fails the step for a retry and changes no seat', async () => {
		const ten = await buy(10, 'ten')
		await buy(1, 'one')
		const seats = await claimMany(ten.bulkCouponId!, 2)
		readSeats.mockRejectedValueOnce(new Error('stripe down'))
		expect(await refund(ten)).toMatchObject({ success: false })
		expect(await live(seats)).toEqual(only(1, 2))
		expect(await deliver(ten)).toMatchObject({ success: true })
		expect(await live(seats)).toEqual(only(1))
	})

	it('one team seat, refunded: that seat ends and the buyer keeps their own place', async () => {
		const own = id('own')
		await db.insert(schema.purchases).values({
			id: own,
			userId: id('buyer'),
			productId: PRODUCT,
			status: 'Valid',
			totalAmount: '100',
		})
		await db.insert(schema.entitlements).values({
			id: id('own-grant'),
			userId: id('buyer'),
			entitlementType: 'content',
			sourceType: 'PURCHASE',
			sourceId: own,
		})
		const one = await buy(1, 'one')
		const couponId = one.bulkCouponId!
		expect(await readCoupon(couponId)).toMatchObject({ maxUses: 1 })
		const seats = await claimMany(couponId, 1)

		const result = await refund(one)

		expect(result).toMatchObject({ success: true, couponRevoked: true })
		expect(await live(seats)).toEqual(only())
		expect((await readCoupon(couponId)).status).toBe(0)
		expect(await claim(couponId, 2)).toBeNull()
		const [place, grant] = await Promise.all([
			db.query.purchases.findFirst({ where: eq(schema.purchases.id, own) }),
			db.query.entitlements.findFirst({
				where: eq(schema.entitlements.sourceId, own),
			}),
		])
		expect(place!.status).toBe('Valid')
		expect(grant!.deletedAt).toBeNull()
	})

	it('the last live purchase still takes the full refund: every seat ends and the coupon is off', async () => {
		const ten = await buy(10, 'ten')
		const one = await buy(1, 'one')
		const couponId = ten.bulkCouponId!
		const seats = await claimMany(couponId, 4)
		await refund(ten)
		readSeats.mockClear()
		expect(await refund(one)).toMatchObject({
			success: true,
			couponRevoked: true,
			heldForReview: null,
		})
		expect(await live(seats)).toEqual(only())
		expect((await readCoupon(couponId)).status).toBe(0)
		expect(readSeats).not.toHaveBeenCalled()
	})
})
