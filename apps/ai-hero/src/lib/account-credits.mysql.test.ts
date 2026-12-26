import { randomUUID } from 'node:crypto'
import * as schema from '@/db/schema'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/mysql2'
import type { Pool } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import {
	hasHadAccountCredit,
	purchaseEarnsCredit,
	spendAccountCredits,
} from './account-credits'
import { createCouponFixturePool } from './coupon-batches/mysql-fixture'

const uri = process.env.AIH_COUPON_CLAIM_MYSQL_URL
const suite = uri ? describe : describe.skip

const CREDIT = 'type-credit'
const OLD = 'product-old'
const NEXT = 'product-next'

suite('credits held on an account, real MySQL', () => {
	let pool: Pool
	let db: any
	let userId: string

	beforeAll(() => {
		const url = new URL(uri!)
		if (
			url.hostname !== '127.0.0.1' ||
			!/^\/coupon_claim.*test$/.test(url.pathname)
		)
			throw new Error('unsafe-account-credit-mysql-test-url')
		pool = createCouponFixturePool(uri!)
		db = drizzle(pool, { schema, mode: 'planetscale' })
	})
	afterAll(async () => {
		await pool?.end()
	})
	beforeEach(() => {
		userId = `user-${randomUUID()}`
	})

	async function code(
		more: Partial<typeof schema.coupon.$inferInsert> = {},
	): Promise<string> {
		const id = `coupon-${randomUUID()}`
		await db.insert(schema.coupon).values({
			id,
			status: 1,
			amountDiscount: 5000,
			restrictedToProductId: NEXT,
			...more,
		})
		return id
	}
	async function hold(
		couponId: string,
		more: Partial<typeof schema.entitlements.$inferInsert> = {},
	) {
		const id = `credit-${randomUUID()}`
		await db.insert(schema.entitlements).values({
			id,
			userId,
			entitlementType: CREDIT,
			sourceType: 'COUPON',
			sourceId: couponId,
			metadata: { eligibilityProductId: OLD },
			...more,
		})
		return id
	}
	const row = async (id: string) =>
		(
			await db
				.select()
				.from(schema.entitlements)
				.where(eq(schema.entitlements.id, id))
		)[0]

	describe('spending', () => {
		const pay = (
			id: string,
			couponIds: string[],
			createdAt: Date | string = new Date(),
		) =>
			spendAccountCredits(db, {
				purchase: { id, userId, createdAt },
				entitlementTypeId: CREDIT,
				couponIds,
			})

		it('spends a credit once and keeps what it came from', async () => {
			const used = await code()
			const credit = await hold(used)
			const kept = await hold(await code())
			const somebodyElse = await hold(used, { userId: `other-${userId}` })
			expect(await pay('first', [used])).toEqual({ marked: 1, alreadyGone: [] })
			expect(await row(credit)).toMatchObject({
				deletedAt: expect.any(Date),
				metadata: { eligibilityProductId: OLD, spentOnPurchaseId: 'first' },
			})
			expect((await row(kept)).deletedAt).toBeNull()
			expect((await row(somebodyElse)).deletedAt).toBeNull()
		})

		it('does not count a repeat for the same purchase', async () => {
			const used = await code()
			await hold(used)
			// The purchase's date comes back from a saved step as text.
			const createdAt = new Date().toISOString()
			await pay('first', [used], createdAt)
			expect(await pay('first', [used], createdAt)).toEqual({
				marked: 0,
				alreadyGone: [],
			})
		})

		it('names only the credit another purchase spent, and changes nothing', async () => {
			const both = await code()
			const fresh = await code()
			const spent = await hold(both)
			await hold(fresh)
			// Both purchases can be saved before either one spends the credit.
			const createdAt = new Date(Date.now() - 5_000)
			await pay('first', [both], createdAt)
			const before = await row(spent)
			expect(await pay('second', [both, fresh], createdAt)).toEqual({
				marked: 1,
				alreadyGone: [both],
			})
			expect(await row(spent)).toEqual(before)
			// The first purchase's step can still repeat afterwards.
			expect((await pay('first', [both], createdAt)).alreadyGone).toEqual([])
		})

		it.each([
			['before the purchase', -60_000, true],
			['after it', 60_000, false],
		])('without a purchase on it, one gone %s', async (_, offset, counts) => {
			const used = await code()
			const createdAt = new Date()
			await hold(used, {
				deletedAt: new Date(createdAt.getTime() + offset),
			})
			expect(await pay('late', [used], createdAt)).toEqual({
				marked: 0,
				alreadyGone: counts ? [used] : [],
			})
		})

		it('uses the second grant of a credit that was spent before', async () => {
			const used = await code()
			await hold(used)
			await pay('first', [used])
			await hold(used)
			expect(await pay('second', [used])).toEqual({
				marked: 1,
				alreadyGone: [],
			})
		})

		it('ignores a coupon the account never held', async () => {
			expect(await pay('first', [await code()])).toEqual({
				marked: 0,
				alreadyGone: [],
			})
		})

		it('keeps a credit that has no details', async () => {
			const used = await code()
			const credit = await hold(used, { metadata: null })
			expect((await pay('first', [used])).marked).toBe(1)
			expect((await row(credit)).metadata).toEqual({
				spentOnPurchaseId: 'first',
			})
		})
	})

	describe('earning one', () => {
		const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute))
		async function buy(
			minute: number,
			status = 'Valid',
			more: Partial<typeof schema.purchases.$inferInsert> = {},
		) {
			const id = `purchase-${randomUUID()}`
			await db.insert(schema.purchases).values({
				id,
				userId,
				productId: OLD,
				totalAmount: '50',
				status,
				createdAt: at(minute),
				...more,
			})
			return id
		}
		const credit = async (
			minute: number,
			gone: boolean,
			marks: Record<string, string> = {},
		) =>
			hold(await code(), {
				createdAt: at(minute),
				deletedAt: gone ? at(minute + 1) : null,
				metadata: { eligibilityProductId: OLD, ...marks },
			})
		const earns = (purchaseId: string) =>
			purchaseEarnsCredit(db, {
				purchaseId,
				userId,
				productId: OLD,
				entitlementTypeId: CREDIT,
			})

		it.each([
			['Valid', true],
			['Restricted', true],
			['Refunded', false],
			['Transferred', false],
		])('a first purchase that is %s: %s', async (status, expected) => {
			expect(await earns(await buy(0, status))).toBe(expected)
		})

		it('not for a purchase that belongs to somebody else', async () => {
			expect(await earns(await buy(0, 'Valid', { userId: 'other' }))).toBe(
				false,
			)
		})

		it('not while a credit for the product is held', async () => {
			const first = await buy(0, 'Refunded')
			await credit(1, false, { earnedByPurchaseId: first })
			expect(await earns(await buy(10))).toBe(false)
		})

		it.each([
			['held', false],
			['gone', true],
		])('not twice for one purchase, its credit %s', async (_, gone) => {
			const named = await buy(0)
			await credit(1, gone, { earnedByPurchaseId: named })
			expect(await earns(named)).toBe(false)
			// Older credits don't name their purchase, but come after it.
			userId = `user-${randomUUID()}`
			const unnamed = await buy(0)
			await credit(1, gone)
			expect(await earns(unnamed)).toBe(false)
		})

		it.each([
			['names its purchase', true],
			['is an older one', false],
		])(
			'again after a refund took the credit back, when it %s',
			async (_, named) => {
				const first = await buy(0, 'Refunded')
				await credit(1, true, named ? { earnedByPurchaseId: first } : {})
				expect(await earns(await buy(10))).toBe(true)
			},
		)

		it('not after a refund when the credit was spent first', async () => {
			const first = await buy(0, 'Refunded')
			await credit(1, true, {
				earnedByPurchaseId: first,
				spentOnPurchaseId: 'purchase-next',
			})
			expect(await earns(await buy(10))).toBe(false)
		})

		it('not while the earlier purchase is still good', async () => {
			await buy(0)
			await credit(1, true)
			expect(await earns(await buy(10))).toBe(false)
		})

		it('whatever happened to credits for other products', async () => {
			await hold(await code(), { metadata: { eligibilityProductId: NEXT } })
			await hold(await code(), { entitlementType: 'type-other' })
			await buy(0, 'Valid', { productId: NEXT })
			expect(await earns(await buy(10))).toBe(true)
		})
	})

	describe('having had one', () => {
		const had = (more = {}) =>
			hasHadAccountCredit(db, {
				userId,
				entitlementTypeId: CREDIT,
				fromProductId: OLD,
				forProductId: NEXT,
				amountInCents: 5000,
				...more,
			})
		const gone = { deletedAt: new Date() }

		it('counts one that is held, spent, or on a coupon since switched off', async () => {
			expect(await had()).toBe(false)
			await hold(await code({ status: 0 }), gone)
			expect(await had()).toBe(true)
			userId = `user-${randomUUID()}`
			await hold(await code())
			expect(await had()).toBe(true)
		})

		it('counts one that is good for any product', async () => {
			await hold(await code({ restrictedToProductId: null }), gone)
			expect(await had()).toBe(true)
		})

		it.each([
			['another amount', { amountInCents: 5001 }],
			['another product bought', { fromProductId: 'product-other' }],
			['another product to buy', { forProductId: 'product-other' }],
			['somebody else', { userId: 'user-other' }],
			['another kind of entitlement', { entitlementTypeId: 'type-other' }],
		])('does not count %s', async (_, more) => {
			await hold(await code(), gone)
			expect(await had(more)).toBe(false)
		})
	})
})
