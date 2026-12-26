import { spawnSync } from 'node:child_process'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { GrantCouponEntitlementsForPurchase } from '../inngest/events/grant-coupon-entitlements-for-purchase'
import { CRASH_COURSE_PPP_ALUMNI_MIGRATION as alumni } from './crash-course-ppp-alumni-backfill'
import * as credit from './crash-course-seat-alumni-credit'

vi.mock('@/db', () => import('../db/client'))
vi.mock('@/coursebuilder/stripe-provider', () => ({ stripeProvider: {} }))
vi.mock('@/lib/entitlements', () => import('./entitlement-source-type'))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (
			_options: unknown,
			_trigger: unknown,
			handler: unknown,
		) => ({ handler }),
	},
}))
vi.mock('@coursebuilder/organizations', () => ({
	createPersonalOrganizationService: () => ({
		ensurePersonalOrganizationWithLearnerRole: async ({
			id,
		}: {
			id: string
		}) => ({
			organization: { id: 'seat-fixture-org' },
			membership: { id: `seat-fixture-member-${id}` },
		}),
	}),
}))

const uri = process.env.AIH_SEAT_ALUMNI_MYSQL_URL
const suite = uri ? describe : describe.skip
const c1 = 'product-3vfob'
const c2 = 'product-wdhub'
const c4 = 'product-pqkk5'
const coupon1 = alumni.sourceProductCoupons[c1]
const grantType = 'seat-fixture-special-credit'
const orgId = 'seat-fixture-org'
const merchantId = 'seat-fixture-merchant'
const accountId = 'seat-fixture-account'

type EventData = GrantCouponEntitlementsForPurchase['data']
const paidAdapter = {
	getUserById: async (id: string) => ({ id, email: `${id}@example.test` }),
	getPriceForProduct: async () => ({ unitAmount: '200' }),
}
type Handler = (args: {
	event: { data: EventData }
	step: { run: <A>(id: string, run: () => Promise<A>) => Promise<A> }
	db: typeof paidAdapter
}) => Promise<unknown>

const seat = (
	userId: string,
	purchaseId = userId,
	productId = c1,
): EventData => ({
	purchaseId,
	userId,
	productId,
	purchaseStatus: 'Valid',
	totalAmount: '0',
	redeemedBulkCouponId: 'seat-fixture-bulk-coupon',
})

suite('Crash Course alumni credit against the app MySQL schema', () => {
	let db: typeof import('../db/client').db
	let close: typeof import('../db/client').closeDatabasePool
	let schema: typeof import('../db/schema')
	let handler: Handler
	const grant = (data: EventData) =>
		handler({
			event: { data },
			step: { run: (_id, task) => task() },
			db: paidAdapter,
		})
	const credits = (userId: string) =>
		db.query.entitlements.findMany({
			where: eq(schema.entitlements.userId, userId),
		})
	const addUser = async (id: string) => {
		await db.insert(schema.users).values({ id, email: `${id}@example.test` })
		await db
			.insert(schema.organizationMemberships)
			.values({
				id: `seat-fixture-member-${id}`,
				userId: id,
				organizationId: orgId,
				invitedById: id,
			})
	}
	const addPurchase = (data: EventData) =>
		db.insert(schema.purchases).values({
			id: data.purchaseId,
			userId: data.userId,
			productId: data.productId,
			organizationId: orgId,
			status: data.purchaseStatus,
			totalAmount: String(data.totalAmount),
			redeemedBulkCouponId: data.redeemedBulkCouponId,
			bulkCouponId: data.bulkCouponId,
		})

	beforeAll(async () => {
		const url = new URL(uri!)
		if (
			url.protocol !== 'mysql:' ||
			url.hostname !== '127.0.0.1' ||
			!/seat.*test/.test(url.pathname)
		) {
			throw new Error('Use a dedicated loopback seat test database')
		}
		vi.stubEnv('DATABASE_URL', url.href)
		;({ db, closeDatabasePool: close } = await import('../db/client'))
		schema = await import('../db/schema')
		const fn =
			await import('../inngest/functions/coupon/grant-coupon-entitlements-for-purchase')
		handler = (
			fn.grantCouponEntitlementsForPurchase as unknown as { handler: Handler }
		).handler
		await db
			.insert(schema.organization)
			.values({ id: orgId, name: 'Synthetic Seat Organization' })
		await db
			.insert(schema.entitlementTypes)
			.values({ id: grantType, name: alumni.entitlementTypeName })
		await db
			.insert(schema.merchantCoupon)
			.values({
				id: merchantId,
				merchantAccountId: accountId,
				identifier: 'coupon-synthetic-provider',
				type: 'special credit',
				status: 1,
				amountDiscount: 20_000,
			})
		await db.insert(schema.coupon).values(
			Object.entries(alumni.sourceProductCoupons).map(([productId, id]) => ({
				id,
				status: 1,
				amountDiscount: 20_000,
				maxUses: -1,
				merchantCouponId: merchantId,
				restrictedToProductId: alumni.targetProductId,
				fields: {
					exclusive: true,
					eligibilityCondition: { type: 'hasValidProductPurchase', productId },
				},
			})),
		)
	})

	afterAll(async () => {
		await close?.()
		vi.unstubAllEnvs()
	})

	it('preserves paid matching and keeps the same canonical credit on replay or later seat', async () => {
		const data = {
			...seat('paid'),
			redeemedBulkCouponId: null,
			totalAmount: '200',
		}
		await addUser(data.userId)
		await addPurchase(data)
		await grant(data)
		await grant(data)
		const laterSeat = seat(data.userId, 'paid-later-seat', c2)
		await addPurchase(laterSeat)
		await expect(grant(laterSeat)).resolves.toEqual({
			checked: true,
			granted: false,
		})
		const result = await credits(data.userId)
		expect(result).toHaveLength(1)
		expect(result[0]).toMatchObject({
			sourceId: coupon1,
			sourceType: 'COUPON',
			entitlementType: grantType,
			metadata: { eligibilityProductId: c1 },
		})
	})

	describe.each([
		// The price of the product, or what was paid for a regional one.
		['Valid', '200', 20_000],
		['Restricted', '30', 3_000],
	])('a %s purchase of a product that earns a credit', (status, paid, amount) => {
		const productId = `product-earns-${status.toLowerCase()}`
		const purchase = (userId: string, purchaseId: string): EventData => ({
			purchaseId,
			userId,
			productId,
			purchaseStatus: status,
			totalAmount: paid,
		})
		const setStatus = (id: string, value: string) =>
			db
				.update(schema.purchases)
				.set({ status: value })
				.where(eq(schema.purchases.id, id))
		const end = (id: string, metadata: Record<string, string>) =>
			db
				.update(schema.entitlements)
				.set({ deletedAt: new Date(), metadata })
				.where(eq(schema.entitlements.id, id))

		beforeAll(async () => {
			await db.insert(schema.coupon).values({
				id: `coupon-${productId}`,
				status: 1,
				amountDiscount: amount,
				maxUses: -1,
				merchantCouponId: merchantId,
				fields: {
					stackable: true,
					eligibilityCondition: { type: 'hasValidProductPurchase', productId },
				},
			})
		})

		it('gives one however often it runs, even at once', async () => {
			const data = purchase(`repeat-${status}`, `repeat-1-${status}`)
			await addUser(data.userId)
			await addPurchase(data)
			await Promise.all([grant(data), grant(data), grant(data)])
			await grant(data)
			const [held, ...rest] = await credits(data.userId)
			expect(rest).toEqual([])
			expect(held).toMatchObject({
				sourceId: `coupon-${productId}`,
				metadata: {
					eligibilityProductId: productId,
					earnedByPurchaseId: data.purchaseId,
				},
			})
			// Spending it doesn't let the same purchase earn another.
			await end(held!.id, { ...held!.metadata, spentOnPurchaseId: 'next' })
			await grant(data)
			expect(await credits(data.userId)).toHaveLength(1)
		})

		it.each([
			['taken back', {}, 2],
			['spent', { spentOnPurchaseId: 'next' }, 1],
		])(
			'buying again after a refund, the credit %s',
			async (how, marks, total) => {
				const user = `again-${how.replace(' ', '-')}-${status}`
				const first = purchase(user, `${user}-1`)
				const second = purchase(user, `${user}-2`)
				await addUser(user)
				await addPurchase(first)
				await grant(first)
				const [held] = await credits(user)
				await end(held!.id, { ...held!.metadata, ...marks })
				await setStatus(first.purchaseId, 'Refunded')
				await addPurchase(second)
				await grant(second)
				await grant(second)
				await grant(first)
				const all = await credits(user)
				expect(all).toHaveLength(total)
				expect(all.filter((row) => !row.deletedAt)).toHaveLength(total - 1)
			},
		)
	})

	it('grants zero-dollar seats once across simultaneous deliveries and different cohorts', async () => {
		const data = seat('seat-holder')
		const another = seat(data.userId, 'seat-holder-second', c4)
		await addUser(data.userId)
		await addPurchase(data)
		await addPurchase(another)
		await expect(grant(data)).resolves.toEqual({ checked: true, granted: true })
		const results = await Promise.all([grant(data), grant(another)])
		expect(results).toEqual(Array(2).fill({ checked: true, granted: false }))
		const result = await credits(data.userId)
		expect(result).toHaveLength(1)
		expect(result[0]).toMatchObject({
			sourceId: coupon1,
			sourceType: 'COUPON',
			entitlementType: grantType,
			organizationId: orgId,
			metadata: { eligibilityProductId: c1 },
		})

		const race = seat('racing-holder')
		const racingSecond = seat(race.userId, 'racing-holder-second', c4)
		await addUser(race.userId)
		await addPurchase(race)
		await addPurchase(racingSecond)
		const concurrent = await Promise.all([grant(race), grant(racingSecond)])
		expect(concurrent).toContainEqual({ checked: true, granted: true })
		expect(concurrent).toContainEqual({ checked: true, granted: false })
		expect(await credits(race.userId)).toHaveLength(1)
	})

	it('rejects C5, non-cohort seats, and stale or excluded purchase statuses', async () => {
		for (const purchaseStatus of [
			'Transferred',
			'Refunded',
			'Disputed',
			'Banned',
		]) {
			const blocked = { ...seat(`status-${purchaseStatus}`), purchaseStatus }
			await addUser(blocked.userId)
			await addPurchase(blocked)
			await expect(grant(blocked)).resolves.toEqual({
				checked: true,
				granted: false,
			})
			await expect(
				grant({ ...blocked, purchaseStatus: 'Valid' }),
			).resolves.toEqual({ checked: true, granted: false })
			expect(await credits(blocked.userId)).toHaveLength(0)
		}
		for (const productId of ['product-s00zs', 'product-non-cohort']) {
			const unknown = seat(`status-${productId}`, undefined, productId)
			await addUser(unknown.userId)
			await addPurchase(unknown)
			await expect(grant(unknown)).resolves.toEqual({
				checked: true,
				granted: false,
			})
			expect(await credits(unknown.userId)).toHaveLength(0)
		}
	})

	it('selects one seat-only user, closes over later ownership, and reruns with zero created', async () => {
		const eligible = seat('backfill-eligible')
		const owned = seat('backfill-owned')
		const legacy = seat('backfill-legacy-credit')
		for (const fixture of [eligible, owned, legacy]) {
			await addUser(fixture.userId)
			await addPurchase(fixture)
		}
		await addPurchase(seat(eligible.userId, 'backfill-eligible-second', c2))
		await addPurchase({
			...owned,
			purchaseId: 'cc-owner',
			productId: alumni.targetProductId,
			redeemedBulkCouponId: null,
			totalAmount: '99',
		})
		await db.insert(schema.entitlements).values({
			id: 'seat-fixture-legacy',
			userId: legacy.userId,
			entitlementType: grantType,
			sourceId: coupon1,
			sourceType: 'COUPON',
			deletedAt: new Date(),
			organizationId: orgId,
			organizationMembershipId: `seat-fixture-member-${legacy.userId}`,
		})
		expect(await credit.verifyCrashCourseAlumniCatalog(db)).toBe(true)
		const cli = (...args: string[]) => {
			const result = spawnSync(
				'node_modules/.bin/tsx',
				['scripts/backfill-crash-course-seat-alumni-credit.ts', ...args],
				{ encoding: 'utf8' },
			)
			expect(result.status, result.stderr).toBe(0)
			return JSON.parse(result.stdout)
		}
		const plan = await credit.planCrashCourseSeatAlumniBackfill(db, grantType)
		expect(plan.counts).toEqual({
			eligible: 1,
			alreadyCredited: 3,
			skipped: {
				cohortBuyer: 1,
				ownsCrashCourse: 1,
				missingMembership: 0,
				missingUser: 0,
			},
		})
		expect(cli()).toEqual(plan.counts)
		expect(await credits(eligible.userId)).toHaveLength(0)
		expect(cli('--apply', '--expect-eligible', '1')).toEqual({
			...plan.counts,
			created: 1,
		})
		expect(cli('--apply', '--expect-eligible', '1')).toMatchObject({
			eligible: 0,
			created: 0,
		})
		expect(await credits(eligible.userId)).toHaveLength(1)
		await expect(
			credit.grantCrashCourseSeatAlumniCredit(
				db,
				{ mode: 'backfill', seat: owned },
				grantType,
			),
		).resolves.toBe(false)
	}, 15_000)
})
