import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createAppCommerceAdapter } from '@/db/commerce-adapter'
import { mysqlTable } from '@/db/mysql-table'
import * as schema from '@/db/schema'
import { eq } from 'drizzle-orm'
import type { MySqlDatabase } from 'drizzle-orm/mysql-core'
import { drizzle } from 'drizzle-orm/mysql2'
import type { Pool } from 'mysql2/promise'
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'

import { getCourseBuilderSchema } from '@coursebuilder/adapter-drizzle/mysql'
import {
	FULL_PRICE_COUPON_REDEEMED_EVENT,
	TEAM_SEAT_REDEMPTION_CREATED_EVENT,
} from '@coursebuilder/core/events/commerce'
import { CourseBuilder } from '@coursebuilder/server/http'

import { withPrivateCompClaim } from './coupon-batches/free-claim-request'
import {
	concurrentlyBehindRowLock,
	createCouponFixturePool,
	waitForFixtureLock,
} from './coupon-batches/mysql-fixture'
import {
	CLAIM_CONTROL_ID,
	PRODUCT as C5,
	TEMPLATE,
} from './coupon-batches/namespace'
import { newSelector, selectorDigest } from './coupon-batches/selector'
import { answerHeldTeamSeat } from './held-team-seat'

// Claiming a free place runs for real, from the HTTP route through the app's
// guards to MySQL. Only events and logging are stubbed.
const logger = vi.hoisted(() => ({
	debug: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
	flush: vi.fn(),
}))
vi.mock('@/server/logger', () => ({
	log: logger,
	createRequestContext: () => ({}),
	withLogContext: (_context: unknown, run: () => unknown) => run(),
}))
vi.mock('@coursebuilder/utils/logger', () => ({ logger }))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: vi.fn() } }))

const uri = process.env.AIH_COUPON_CLAIM_MYSQL_URL
const suite = uri ? describe : describe.skip
const GUESSED = 'purchase.team_guessed'
const NOT_LINKED = 'purchase.upgrade_not_linked'

function assertLoopbackTestDatabase(raw: string) {
	const url = new URL(raw)
	if (
		url.hostname !== '127.0.0.1' ||
		!/^\/coupon_claim.*test$/.test(url.pathname)
	)
		throw new Error('unsafe-coupon-claim-mysql-test-url')
	return raw
}

const COURSE = `product-${randomUUID().slice(0, 8)}`
const INACTIVE = 'adapter.coupon.redeem.inactive'
const LOGIN_EMAIL = {
	id: 'postmark',
	type: 'email',
	options: { from: 'support@example.test' },
} as never
const ON = 1
const OFF = 0
const OTHER = 2
const refusal = (message: string) => ({
	purchase: null,
	redeemingForCurrentUser: false,
	error: { message },
})
const HAS_ACCESS = refusal('team-seat-redemption-already-claimed')
const NOT_READY = refusal('team-seat-access-not-ready')
const BONUS = JSON.stringify({ v: 1, b: [['access', 'workshop', 'bonus']] })

suite('claiming a free place, real MySQL', () => {
	let pool: Pool
	let db: MySqlDatabase<any, any, typeof schema>
	let adapter: ReturnType<typeof createAppCommerceAdapter>
	let run: string
	const sendEvent = vi.fn(async (_event: { name: string; data: object }) => {})
	const email = (name: string) => `${name}-${run}@example.test`

	beforeAll(async () => {
		// The adapter logs through the real package, whichever test runs first.
		const { setLogger } = await vi.importActual<
			typeof import('@coursebuilder/utils/logger')
		>('@coursebuilder/utils/logger')
		setLogger(logger)
		pool = createCouponFixturePool(assertLoopbackTestDatabase(uri!))
		db = drizzle(pool, { schema, mode: 'planetscale' }) as any
		adapter = createAppCommerceAdapter(
			db as never,
			async () => {},
			() => pool.getConnection(),
		)
		// The private code rows have fixed ids, so a second run finds them there.
		await db
			.insert(schema.products)
			.ignore()
			.values(
				[COURSE, C5].map((id) => ({
					id,
					name: 'Synthetic Course',
					type: 'self-paced',
					status: 1,
					quantityAvailable: -1,
					fields: { slug: `slug-${id}`, state: 'published' },
				})),
			)
		await db
			.insert(schema.couponBatchControl)
			.ignore()
			.values({ id: CLAIM_CONTROL_ID, enabled: 0, claimsEnabled: 1 })
	})
	afterAll(async () => {
		await pool?.end()
	})
	beforeEach(() => {
		vi.clearAllMocks()
		vi.stubEnv('AIH_COUPON_BATCH_ENABLED', 'true')
		run = randomUUID().slice(0, 8)
	})
	afterEach(() => {
		vi.unstubAllEnvs()
	})

	type NewCoupon = Partial<typeof schema.coupon.$inferInsert>
	async function code(status: number, more: NewCoupon = {}) {
		const id = more.id ?? randomUUID()
		await db.insert(schema.coupon).values({
			id,
			status,
			maxUses: 1,
			percentageDiscount: '1.00',
			restrictedToProductId: COURSE,
			...more,
		})
		return id
	}
	/** A team's code: the same row, with the purchase that paid for its seats. */
	async function teamCode(
		status: number,
		purchase: 'Valid' | 'Restricted' | 'Refunded',
		seats: number,
		{ id = randomUUID(), ...more }: NewCoupon = {},
	) {
		await code(status, { id, maxUses: seats, ...more })
		await db.insert(schema.purchases).values({
			id: `purch-${id}`,
			userId: `buyer-${run}`,
			productId: more.restrictedToProductId ?? COURSE,
			bulkCouponId: id,
			totalAmount: '100',
			status: purchase,
		})
		return id
	}
	/** Seats paid for at checkout, by the buyer `teamCode` gives its codes to. */
	const buy = (
		order: string,
		quantity: number,
		from: Pick<typeof adapter, 'createMerchantChargeAndPurchase'> = adapter,
		more: {
			bulk?: boolean
			organizationId?: string
			purchaseBenefitsTransport?: string
			upgradedFromPurchaseId?: string
		} = {},
	) =>
		from.createMerchantChargeAndPurchase({
			userId: `buyer-${run}`,
			productId: COURSE,
			stripeChargeId: `ch_${order}_${run}`,
			stripeChargeAmount: quantity * 10_000,
			quantity,
			merchantAccountId: 'merchant',
			merchantProductId: 'merchant-product',
			merchantCustomerId: 'merchant-customer',
			checkoutSessionId: `cs_${order}_${run}`,
			appliedPPPStripeCouponId: undefined,
			upgradedFromPurchaseId: undefined,
			usedCouponId: undefined,
			...more,
		})
	const row = (id: string) =>
		db.query.coupon.findFirst({ where: eq(schema.coupon.id, id) })
	const seats = async (id: string) => {
		const found = await row(id)
		return found && { status: found.status, maxUses: found.maxUses }
	}
	/** A private free code: the browser holds the selector, the row its digest. */
	async function batchCode(status: number) {
		const selector = newSelector()
		const id = await code(status, {
			id: `batch-coupon-${randomUUID()}`,
			code: selectorDigest(selector),
			restrictedToProductId: C5,
			expires: new Date(Date.now() + 86_400_000),
			fields: { couponBatchTemplate: TEMPLATE },
		})
		return { selector, id }
	}

	/** The visitor's route, as the claim dialog calls it, for a name or an exact address. */
	async function claim(
		couponId: string,
		who: string | { address: unknown },
		product = COURSE,
		sendEmail = false,
		providers = sendEmail ? [LOGIN_EMAIL] : [],
		signedIn: () => Promise<{ id: string } | null> = async () => null,
	) {
		const response = await withPrivateCompClaim(
			new Request('https://example.test/api/coursebuilder/redeem/coupon', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					couponId,
					email: typeof who === 'string' ? email(who) : who.address,
					productIds: [product],
					sendEmail,
				}),
			}),
			(request) =>
				CourseBuilder(request, {
					baseUrl: 'https://example.test',
					basePath: '/api/coursebuilder',
					adapter: {
						...adapter,
						redeemFullPriceCoupon: answerHeldTeamSeat(
							db as never,
							adapter.redeemFullPriceCoupon,
						),
					},
					providers,
					authConfig: {} as never,
					getCurrentUser: signedIn as never,
					inngest: { send: sendEvent } as never,
					logger,
				}),
		)
		const text = await response.text()
		const answer = text.startsWith('{') ? JSON.parse(text) : {}
		return {
			status: response.status,
			body: text.replaceAll(couponId, '<code>'),
			answer,
			purchase: answer.purchase
				? ((await db.query.purchases.findFirst({
						where: eq(schema.purchases.id, answer.purchase.id),
					})) ?? null)
				: null,
			emailSent: answer.emailSent,
		}
	}
	const load = createRequire(import.meta.url)
	function commonjs() {
		const { mySqlDrizzleAdapter } = load(
			'@coursebuilder/adapter-drizzle/mysql',
		) as typeof import('@coursebuilder/adapter-drizzle/mysql')
		return mySqlDrizzleAdapter(db as never, mysqlTable)
	}
	/** The package's separate CommonJS file for each step. */
	function commonjsFiles() {
		const folder = join(
			dirname(load.resolve('@coursebuilder/adapter-drizzle/mysql')),
			'workflows',
		)
		const port = { client: db, tables: getCourseBuilderSchema(mysqlTable) }
		return {
			...load(
				join(folder, 'create-merchant-charge-and-purchase.cjs'),
			).createMerchantChargeAndPurchaseWorkflow(port),
			...load(
				join(folder, 'redeem-full-price-coupon.cjs'),
			).createRedeemFullPriceCouponWorkflow(port, adapter),
		} as ReturnType<typeof commonjs>
	}
	const used = async (id: string) => (await row(id))?.usedCount
	const account = (who: string) =>
		db.query.users.findFirst({ where: eq(schema.users.email, email(who)) })
	const inactiveLines = () =>
		logger.info.mock.calls.filter(([event]) => event === INACTIVE)

	/** Switch a code off after something has read it and before it takes the row. */
	async function switchedOffMidway<T>(
		id: string,
		waitsOn: string,
		start: () => Promise<T>,
	) {
		const other = await pool.getConnection()
		try {
			await other.beginTransaction()
			await other.query('UPDATE AI_Coupon SET status = 0 WHERE id = ?', [id])
			const claiming = start()
			await waitForFixtureLock(pool, other.threadId, waitsOn)
			await other.commit()
			return await claiming
		} finally {
			await other.rollback()
			other.release()
		}
	}

	it('gives a place for an active code', async () => {
		const id = await code(ON)
		const claimed = await claim(id, 'friend')
		expect(claimed.purchase).toMatchObject({
			productId: COURSE,
			couponId: id,
			redeemedBulkCouponId: null,
		})
		expect(await used(id)).toBe(1)
		expect(inactiveLines()).toEqual([])
	})

	it.each([
		[OFF, 'an inactive code'],
		[OTHER, 'a code with any other status'],
	])('status %i: answers %s like one that does not exist', async (status) => {
		const id = await code(status)
		const refused = await claim(id, 'stranger')
		expect(refused).toEqual(await claim(randomUUID(), 'stranger'))
		expect(refused.purchase).toBeNull()
		expect(await used(id)).toBe(0)
		expect(await account('stranger')).toBeUndefined()

		// One line, for the inactive code only, and it doesn't name the code.
		expect(inactiveLines()).toEqual([[INACTIVE, { productId: COURSE }]])
	})

	it('answers the same when the request names no product', async () => {
		const ask = (couponId: string) =>
			adapter
				.redeemFullPriceCoupon({ couponId, email: email('direct') } as never)
				.catch((error: Error) => error.message)
		expect(await ask(await code(OFF))).toEqual(await ask(randomUUID()))
	})

	it.each([
		['one place', () => code(ON)],
		['team seats', () => teamCode(ON, 'Valid', 3)],
	])(
		'refuses a code for %s switched off partway through a claim',
		async (_name, create) => {
			const id = await create()
			const late = await switchedOffMidway(id, 'update `AI_Coupon`', () =>
				claim(id, 'late'),
			)
			expect(late).toEqual(await claim(randomUUID(), 'late'))
			expect(await used(id)).toBe(0)
			expect(
				await db.query.purchases.findFirst({
					where: eq(schema.purchases.redeemedBulkCouponId, id),
				}),
			).toBeUndefined()
			expect(inactiveLines()).toEqual([[INACTIVE, { productId: COURSE }]])
		},
	)

	it('does not call a used-up code inactive', async () => {
		const id = await code(ON)
		expect((await claim(id, 'first')).purchase).not.toBeNull()
		expect((await claim(id, 'second')).purchase).toBeNull()
		expect(inactiveLines()).toEqual([])
	})

	it('gives one place when two people claim the last one together', async () => {
		const id = await code(ON)
		const gate = await pool.getConnection()
		await gate.beginTransaction()
		await gate.query('SELECT id FROM AI_Coupon WHERE id = ? FOR UPDATE', [id])
		const both = Promise.all([claim(id, 'left'), claim(id, 'right')])
		await waitForFixtureLock(pool, gate.threadId, 'update `AI_Coupon`')
		await gate.commit()
		gate.release()
		expect((await both).filter(({ purchase }) => purchase)).toHaveLength(1)
		expect(await used(id)).toBe(1)
		expect(inactiveLines()).toEqual([])
	})

	describe('team seats', () => {
		it.each(['Valid', 'Restricted'] as const)(
			'gives every seat of a %s purchase',
			async (purchase) => {
				const id = await teamCode(ON, purchase, 2)
				for (const who of ['one', 'two'])
					expect((await claim(id, who)).purchase).toMatchObject({
						redeemedBulkCouponId: id,
					})
				expect(await used(id)).toBe(2)
			},
		)

		it.each([
			['refunded, one seat', OFF, 'Refunded', 1],
			['refunded, several seats', OFF, 'Refunded', 5],
			['paid, code inactive', OFF, 'Valid', 5],
			['refunded, code still active', ON, 'Refunded', 5],
		] as const)(
			'gives none when %s',
			async (_name, status, purchase, seats) => {
				const id = await teamCode(status, purchase, seats)
				expect((await claim(id, 'member')).purchase).toBeNull()
				expect(await used(id)).toBe(0)
				expect(await account('member')).toBeUndefined()
			},
		)

		it('gives seats bought through checkout, and seats added later', async () => {
			const { bulkCouponId } = await buy('team', 2)
			expect((await buy('more', 1)).bulkCouponId).toBe(bulkCouponId)
			for (const who of ['one', 'two', 'three'])
				expect((await claim(bulkCouponId!, who)).purchase).not.toBeNull()
			expect((await claim(bulkCouponId!, 'four')).purchase).toBeNull()
		})

		it.each([
			[1, OFF],
			[3, OFF],
			[3, OTHER],
		])(
			'puts %i more seats on a new code when the old one has status %i',
			async (quantity, status) => {
				const old = await teamCode(status, 'Valid', 5)
				const { bulkCouponId } = await buy('more', quantity)
				// Still a team purchase, even for one seat.
				expect(bulkCouponId).toEqual(expect.any(String))
				expect(bulkCouponId).not.toBe(old)
				expect(await seats(bulkCouponId!)).toEqual({
					status: ON,
					maxUses: quantity,
				})
				expect(await seats(old)).toEqual({ status, maxUses: 5 })
				expect((await claim(bulkCouponId!, 'member')).purchase).toMatchObject({
					redeemedBulkCouponId: bulkCouponId,
					couponId: null,
				})

				// The next order finds the new code.
				expect((await buy('again', 1)).bulkCouponId).toBe(bulkCouponId)
			},
		)

		it.each([
			['no team', async () => {}],
			['a refunded team', () => teamCode(ON, 'Refunded', 5)],
			[
				'a team on another course',
				() => teamCode(ON, 'Valid', 5, { restrictedToProductId: C5 }),
			],
		])(
			'sells one place, not a team seat, to a buyer with %s',
			async (_name, before) => {
				const id = await before()
				expect(await buy('alone', 1)).toMatchObject({
					productId: COURSE,
					bulkCouponId: null,
				})
				if (id) expect(await seats(id)).toEqual({ status: ON, maxUses: 5 })
			},
		)

		describe.each([
			['ESM', () => adapter],
			['CommonJS', commonjs],
			['CommonJS files', commonjsFiles],
		] as const)(
			'one more order from a buyer with a team (%s)',
			(_build, from) => {
				const guesses = () =>
					logger.warn.mock.calls.filter(([event]) => event === GUESSED)

				it.each([ON, OFF])(
					'is their own place when they say so (code status %i)',
					async (status) => {
						const id = await teamCode(status, 'Valid', 3)
						const bought = await buy('own', 1, from(), { bulk: false })
						expect(bought).toMatchObject({
							status: 'Valid',
							bulkCouponId: null,
						})
						expect(await seats(id)).toEqual({ status, maxUses: 3 })
						expect(guesses()).toEqual([])
					},
				)

				it('is a team seat when they say so', async () => {
					const id = await teamCode(ON, 'Valid', 3)
					const bought = await buy('seat', 1, from(), { bulk: true })
					expect(bought.bulkCouponId).toBe(id)
					expect(await seats(id)).toEqual({ status: ON, maxUses: 4 })
					expect(guesses()).toEqual([])
				})

				it('is for the team when it has two seats, whatever they say', async () => {
					const id = await teamCode(ON, 'Valid', 3)
					const bought = await buy('two', 2, from(), { bulk: false })
					expect(bought.bulkCouponId).toBe(id)
					expect(await seats(id)).toEqual({ status: ON, maxUses: 5 })
					expect(guesses()).toEqual([])
				})

				it('is taken to be a team seat when nobody says, and that is logged', async () => {
					const id = await teamCode(ON, 'Valid', 3)
					const bought = await buy('unsaid', 1, from())
					expect(bought.bulkCouponId).toBe(id)
					expect(await seats(id)).toEqual({ status: ON, maxUses: 4 })
					expect(guesses()).toEqual([
						[
							GUESSED,
							{
								purchaseId: bought.id,
								productId: COURSE,
								userId: `buyer-${run}`,
								checkoutSessionId: `cs_unsaid_${run}`,
							},
						],
					])

					// The same payment again changes nothing and guesses nothing.
					expect((await buy('unsaid', 1, from())).id).toBe(bought.id)
					expect(await seats(id)).toEqual({ status: ON, maxUses: 4 })
					expect(guesses()).toHaveLength(1)
				})

				it('is saved even when the log breaks', async () => {
					const id = await teamCode(ON, 'Valid', 3)
					logger.warn.mockImplementationOnce(() => {
						throw new Error('log down')
					})
					expect((await buy('unsaid', 1, from())).bulkCouponId).toBe(id)
					logger.warn.mockRejectedValueOnce(new Error('log down'))
					expect((await buy('unsaid-2', 1, from())).bulkCouponId).toBe(id)
				})
			},
		)

		describe.each([
			['ESM', () => adapter],
			['CommonJS', commonjs],
			['CommonJS files', commonjsFiles],
		] as const)('full access for a regional place (%s)', (_build, from) => {
			type Status = 'Valid' | 'Restricted' | 'Refunded' | 'Disputed'
			const place = async (
				name: string,
				status: Status,
				more: Partial<typeof schema.purchases.$inferInsert> = {},
			) => {
				const id = `${name}-${run}`
				await db.insert(schema.purchases).values({
					id,
					userId: `buyer-${run}`,
					productId: COURSE,
					totalAmount: '149.5',
					status,
					...more,
				})
				return id
			}
			const link = async (id: string) =>
				(
					await db.query.purchases.findFirst({
						where: eq(schema.purchases.id, id),
					})
				)?.upgradedFromId
			const upgrade = (order: string, upgradedFromPurchaseId: string) =>
				buy(order, 1, from(), { bulk: false, upgradedFromPurchaseId })
			const notLinked = () =>
				logger.warn.mock.calls.filter(([event]) => event === NOT_LINKED)

			it('is linked to that place', async () => {
				const mine = await place('mine', 'Restricted')
				expect(await upgrade('first', mine)).toMatchObject({
					status: 'Valid',
					upgradedFromId: mine,
				})
				expect(notLinked()).toEqual([])
			})

			it('takes the link over from an upgrade that was refunded', async () => {
				const mine = await place('mine', 'Restricted')
				const before = await place('before', 'Refunded', {
					upgradedFromId: mine,
				})
				expect(await upgrade('again', mine)).toMatchObject({
					status: 'Valid',
					upgradedFromId: mine,
				})
				expect(await link(before)).toBeNull()
				expect(notLinked()).toEqual([])
			})

			it.each(['Valid', 'Restricted', 'Disputed'] as const)(
				'is saved without a link when a %s purchase has it, and that is logged once',
				async (status) => {
					const mine = await place('mine', 'Restricted')
					const other = await place('other', status, {
						userId: `other-${run}`,
						upgradedFromId: mine,
					})
					const bought = await upgrade('late', mine)
					expect(bought).toMatchObject({
						status: 'Valid',
						upgradedFromId: null,
					})
					expect((await upgrade('late', mine)).id).toBe(bought.id)
					expect(await link(other)).toBe(mine)
					expect(notLinked()).toEqual([
						[
							NOT_LINKED,
							{
								purchaseId: bought.id,
								upgradedFromPurchaseId: mine,
								productId: COURSE,
								userId: `buyer-${run}`,
								checkoutSessionId: `cs_late_${run}`,
							},
						],
					])
				},
			)

			it('saves both when two are paid at once', async () => {
				const mine = await place('mine', 'Restricted')
				// New charges next to each other can lock each other out. One that
				// sorts between them keeps that out of this test.
				await db.insert(schema.merchantCharge).values({
					id: `mc_middle_${run}`,
					identifier: `ch_middle_${run}`,
					userId: `other-${run}`,
					merchantAccountId: 'merchant',
					merchantProductId: 'merchant-product',
					merchantCustomerId: 'merchant-customer',
				})
				const both = await concurrentlyBehindRowLock(
					pool,
					'SELECT id FROM AI_Purchase WHERE id = ? FOR UPDATE',
					mine,
					'AI_Purchase',
					() => Promise.all([upgrade('left', mine), upgrade('right', mine)]),
				)
				expect(both.map(({ upgradedFromId }) => upgradedFromId).sort()).toEqual(
					[mine, null].sort(),
				)
				expect(notLinked()).toHaveLength(1)
			})

			it('says which upgrade is active', async () => {
				const mine = await place('mine', 'Restricted')
				if (!('getActiveUpgrade' in from())) return
				const active = () => from().getActiveUpgrade(mine)
				expect(await active()).toBeNull()
				await place('before', 'Refunded', { upgradedFromId: mine })
				expect(await active()).toBeNull()
				const { id } = await upgrade('again', mine)
				expect(await active()).toMatchObject({ id })
				for (const status of ['Restricted', 'Disputed'] as const) {
					await db
						.update(schema.purchases)
						.set({ status })
						.where(eq(schema.purchases.id, id))
					expect((await active())?.id).toBe(
						status === 'Restricted' ? id : undefined,
					)
				}
			})
		})

		it.each([
			['refunded team', 'Refunded', COURSE],
			['team on another course', 'Valid', C5],
		] as const)(
			'gives new seats their own code, not the one from a %s',
			async (_name, purchase, restrictedToProductId) => {
				const old = await teamCode(ON, purchase, 5, { restrictedToProductId })
				const { bulkCouponId } = await buy('team', 2)
				expect(bulkCouponId).not.toBe(old)
				expect(await seats(bulkCouponId!)).toEqual({ status: ON, maxUses: 2 })
				expect(await seats(old)).toEqual({ status: ON, maxUses: 5 })
			},
		)

		it('puts the organization and the bonus on a new code', async () => {
			const { bulkCouponId } = await buy('team', 2, adapter, {
				organizationId: `org-${run}`,
				purchaseBenefitsTransport: BONUS,
			})
			expect(await row(bulkCouponId!)).toMatchObject({
				organizationId: `org-${run}`,
				fields: { purchaseBenefits: [expect.any(Object)] },
			})
		})

		it('keeps what the code already holds when a bonus is added', async () => {
			const id = await teamCode(ON, 'Valid', 2, { fields: { note: 'kept' } })
			await buy('more', 1, adapter, { purchaseBenefitsTransport: BONUS })
			expect((await row(id))?.fields).toEqual({
				note: 'kept',
				purchaseBenefits: [expect.any(Object)],
			})
		})

		it('gives one person one seat, even on a one-seat code', async () => {
			const id = await teamCode(ON, 'Valid', 1)
			expect((await claim(id, 'member')).purchase).toMatchObject({
				redeemedBulkCouponId: id,
				couponId: null,
			})
			await buy('more', 1)
			expect((await claim(id, 'member')).answer).toEqual(NOT_READY)
			expect(await used(id)).toBe(1)
		})

		describe('claiming again', () => {
			const DAY = 86_400_000
			/** What the job after a claim writes, or what is left of it. */
			const giveAccess = (
				purchaseId: string,
				more: Partial<typeof schema.entitlements.$inferInsert> = {},
			) =>
				db.insert(schema.entitlements).values({
					id: randomUUID(),
					entitlementType: 'type',
					sourceType: 'PURCHASE',
					sourceId: purchaseId,
					...more,
				})
			/** One person on a code for `seats`, who then presses again. */
			async function memberOf(seats: number) {
				const id = await teamCode(ON, 'Valid', seats)
				const { purchase } = await claim(id, 'member')
				return { id, purchaseId: purchase!.id }
			}

			describe.each([
				['full', 1],
				['with seats left', 3],
			])('on a code that is %s', (_name, seats) => {
				it('says they have access when they do', async () => {
					const { id, purchaseId } = await memberOf(seats)
					await giveAccess(purchaseId, { deletedAt: new Date() })
					await giveAccess(purchaseId, {
						expiresAt: new Date(Date.now() + DAY),
					})
					expect((await claim(id, 'member')).answer).toEqual(HAS_ACCESS)
					expect((await claim(id, 'MEMBER')).answer).toEqual(HAS_ACCESS)
					expect(await used(id)).toBe(1)
				})

				it.each([
					['was never set up', null],
					['was taken away', { deletedAt: new Date() }],
					['has ended', { expiresAt: new Date(Date.now() - DAY) }],
					['came from something else', { sourceType: 'MANUAL' }],
				])('says the seat is saved when access %s', async (_why, left) => {
					const { id, purchaseId } = await memberOf(seats)
					if (left) await giveAccess(purchaseId, left)
					expect((await claim(id, 'member')).answer).toEqual(NOT_READY)
					expect(await used(id)).toBe(1)
				})
			})

			it('tells a Restricted seat the same', async () => {
				const { id, purchaseId } = await memberOf(1)
				await db
					.update(schema.purchases)
					.set({ status: 'Restricted' })
					.where(eq(schema.purchases.id, purchaseId))
				expect((await claim(id, 'member')).answer).toEqual(NOT_READY)
			})

			it.each<[string, (seat: { id: string; purchaseId: string }) => unknown]>([
				[
					'the code is switched off',
					({ id }) =>
						db
							.update(schema.coupon)
							.set({ status: OFF })
							.where(eq(schema.coupon.id, id)),
				],
				[
					'the seat was refunded',
					({ purchaseId }) =>
						db
							.update(schema.purchases)
							.set({ status: 'Refunded' })
							.where(eq(schema.purchases.id, purchaseId)),
				],
			])('answers like an unknown code when %s', async (_why, change) => {
				const seat = await memberOf(1)
				await giveAccess(seat.purchaseId)
				await change(seat)
				expect(await claim(seat.id, 'member')).toEqual(
					await claim(randomUUID(), 'member'),
				)
			})

			it("does not count a seat on another team's code", async () => {
				const full = await memberOf(1)
				const theirs = await teamCode(ON, 'Valid', 3)
				const { purchase } = await claim(theirs, 'elsewhere')
				await giveAccess(purchase!.id)
				expect(await claim(full.id, 'elsewhere')).toEqual(
					await claim(randomUUID(), 'nobody'),
				)
			})

			it('does not take somebody with an accent for somebody without', async () => {
				const id = await teamCode(ON, 'Valid', 1)
				const { purchase } = await claim(id, 'member')
				await giveAccess(purchase!.id)
				// A claim refuses an accent, but an older account can have one.
				await db
					.update(schema.users)
					.set({ email: email('josé') })
					.where(eq(schema.users.id, purchase!.userId!))
				expect(await claim(id, 'jose')).toEqual(
					await claim(randomUUID(), 'nobody'),
				)
			})

			it('answers a stranger on a full code like an unknown code', async () => {
				const { id, purchaseId } = await memberOf(1)
				await giveAccess(purchaseId)
				expect(await claim(id, 'stranger')).toEqual(
					await claim(randomUUID(), 'stranger'),
				)
			})
		})

		it.each([
			['first', 'a', 'b'],
			['last', 'b', 'a'],
		])(
			'adds seats to the active code when the inactive one comes %s',
			async (_name, off, on) => {
				const inactive = await teamCode(OFF, 'Valid', 5, {
					id: `${off}-${run}`,
				})
				const active = await teamCode(ON, 'Valid', 2, {
					id: `${on}-${run}`,
				})
				expect((await buy('more', 2)).bulkCouponId).toBe(active)
				expect(await seats(active)).toEqual({ status: ON, maxUses: 4 })
				expect(await seats(inactive)).toEqual({ status: OFF, maxUses: 5 })
			},
		)

		it('uses a new code when the old one goes inactive during the order', async () => {
			const old = await teamCode(ON, 'Valid', 5)
			const { bulkCouponId } = await switchedOffMidway(old, 'for update', () =>
				buy('more', 1),
			)
			expect(bulkCouponId).not.toBe(old)
			expect(await seats(bulkCouponId!)).toEqual({ status: ON, maxUses: 1 })
			expect(await seats(old)).toEqual({ status: OFF, maxUses: 5 })
		})

		it.each([
			['CommonJS build', commonjs],
			['separate CommonJS files', commonjsFiles],
		])('sells and gives a team seat in the %s too', async (_name, build) => {
			const old = await teamCode(OFF, 'Valid', 5)
			const { bulkCouponId } = await buy('more', 1, build() as never)
			expect(bulkCouponId).not.toBe(old)
			expect(await seats(bulkCouponId!)).toEqual({ status: ON, maxUses: 1 })
			const claimed = await build().redeemFullPriceCoupon({
				couponId: bulkCouponId!,
				email: email('member'),
				productIds: [COURSE],
				redeemingProductId: COURSE,
			})
			expect(claimed?.purchase).toMatchObject({
				redeemedBulkCouponId: bulkCouponId,
				couponId: null,
			})
		})
	})

	it.each([ON, OFF])(
		'never gives a place for a gift row (%i)',
		async (status) => {
			const id = await code(status, { fields: { purpose: 'legend-gift' } })
			expect((await claim(id, 'gift')).purchase).toBeNull()
			expect(await used(id)).toBe(0)
			expect(await account('gift')).toBeUndefined()
		},
	)

	it('checks both times in the CommonJS build too', async () => {
		const take = (couponId: string, who: string) =>
			commonjs().redeemFullPriceCoupon({
				couponId,
				email: email(who),
				productIds: [COURSE],
				redeemingProductId: COURSE,
			})

		const on = await code(ON)
		expect((await take(on, 'friend'))?.purchase).toMatchObject({ couponId: on })

		const off = await code(OFF)
		expect(await take(off, 'stranger')).toBeNull()
		expect(await account('stranger')).toBeUndefined()

		const late = await code(ON)
		expect(
			await switchedOffMidway(late, 'update `AI_Coupon`', () =>
				take(late, 'late'),
			),
		).toBeNull()
		expect(await used(late)).toBe(0)
	})

	describe('the login email after a claim', () => {
		const postmark = vi.fn<Parameters<typeof fetch>, Promise<Response>>()
		const EMAIL_WAIT_MS = 8_000
		/** Records the wait a claim asks for. `skip` lets it pass at once. */
		function watchTheWait(skip: boolean) {
			const real = setTimeout
			const waits: unknown[] = []
			vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
				run: () => void,
				ms?: number,
				...rest: []
			) => {
				waits.push(ms)
				return real(run, skip && ms === EMAIL_WAIT_MS ? 0 : ms, ...rest)
			}) as typeof setTimeout)
			return waits
		}
		beforeEach(() => {
			vi.stubEnv('POSTMARK_API_KEY', 'synthetic')
			vi.stubEnv('SKIP_EMAIL', '')
			vi.stubGlobal('fetch', postmark)
			vi.spyOn(console, 'error').mockImplementation(() => {})
		})
		afterEach(() => {
			postmark.mockReset()
			vi.unstubAllGlobals()
			vi.restoreAllMocks()
		})

		it('says the email went out', async () => {
			postmark.mockResolvedValue(Response.json({}))
			const id = await code(ON)
			const claimed = await claim(id, 'friend', COURSE, true)
			expect(claimed).toMatchObject({ status: 200, emailSent: true })
			expect(claimed.purchase).toMatchObject({ couponId: id })
			expect(postmark).toHaveBeenCalledTimes(1)

			// The link signs them in on the page where their course starts.
			const mail = JSON.parse(String(postmark.mock.calls[0]![1]!.body))
			expect(mail.To).toBe(email('friend'))
			expect(decodeURIComponent(decodeURIComponent(mail.TextBody))).toContain(
				`https://example.test/welcome?purchaseId=${claimed.purchase!.id}`,
			)
		})

		it('cannot say so without an email provider', async () => {
			const id = await code(ON)
			const claimed = await claim(id, 'friend', COURSE, true, [])
			expect(claimed).toMatchObject({ status: 200, emailSent: false })
			expect(claimed.purchase).not.toBeNull()
			expect(postmark).not.toHaveBeenCalled()
		})

		const signUp = () =>
			adapter.createUser!({ email: email('friend') } as never)
		const people: [string, () => Promise<{ id: string } | null>, string][] = [
			['a new person', async () => null, 'redeem.inngest-send'],
			[
				'someone with an account who is signed out',
				async () => {
					await signUp()
					return null
				},
				'redeem.inngest-send',
			],
			[
				'someone signed in',
				signUp as never,
				'redeem.current-user.inngest-send',
			],
		]
		it.each(people)('asks for access for %s', async (_who, before) => {
			const user = await before()
			postmark.mockResolvedValue(Response.json({}))
			const claimed = await claim(
				await teamCode(ON, 'Valid', 3),
				'friend',
				COURSE,
				true,
				[LOGIN_EMAIL],
				async () => user,
			)
			const purchaseId = claimed.purchase!.id
			expect(sendEvent.mock.calls.map(([event]) => event)).toEqual([
				expect.objectContaining({
					name: TEAM_SEAT_REDEMPTION_CREATED_EVENT,
					data: expect.objectContaining({ redeemedPurchaseId: purchaseId }),
				}),
				expect.objectContaining({
					name: FULL_PRICE_COUPON_REDEEMED_EVENT,
					data: expect.objectContaining({ purchaseId }),
				}),
			])
		})

		it.each(people)(
			'reports a failed request for access for %s',
			async (_who, before, context) => {
				const user = await before()
				sendEvent.mockRejectedValueOnce(new Error('offline'))
				const claimed = await claim(
					await code(ON),
					'friend',
					COURSE,
					true,
					[LOGIN_EMAIL],
					async () => user,
				)
				expect(claimed.purchase).toBeNull()
				expect(claimed.body).toContain('unable-to-send-inngest-event')
				expect(logger.error).toHaveBeenCalledWith(
					expect.any(Error),
					expect.objectContaining({ context }),
				)
				expect(postmark).not.toHaveBeenCalled()
			},
		)

		const claimAs = async (
			signedIn: () => Promise<{ id: string } | null>,
			sendEmail = true,
			couponId?: string,
		) =>
			claim(
				couponId ?? (await teamCode(ON, 'Valid', 3)),
				'friend',
				COURSE,
				sendEmail,
				[LOGIN_EMAIL],
				signedIn,
			)

		it('answers someone with an account like a new person when signed out', async () => {
			postmark.mockResolvedValue(Response.json({}))
			const fresh = await claimAs(async () => null)
			run = randomUUID().slice(0, 8)
			await signUp()
			const known = await claimAs(async () => null)
			for (const claimed of [fresh, known])
				expect(claimed.answer).toEqual({
					purchase: { id: expect.any(String) },
					redeemingForCurrentUser: false,
					emailSent: true,
				})
			expect(postmark).toHaveBeenCalledTimes(2)
		})

		it('emails the person it is for when somebody else is signed in', async () => {
			postmark.mockResolvedValue(Response.json({}))
			const other = await adapter.createUser!({
				id: `other-${run}`,
				email: email('other'),
				emailVerified: null,
			} as never)
			const { answer } = await claimAs(async () => other as { id: string })
			expect(answer).toMatchObject({
				redeemingForCurrentUser: false,
				emailSent: true,
			})
			const mail = JSON.parse(String(postmark.mock.calls[0]![1]!.body))
			expect(mail.To).toBe(email('friend'))
		})

		it('sends no email to the person signed in', async () => {
			const user = (await signUp()) as { id: string }
			const { answer } = await claimAs(async () => user)
			expect(answer).toEqual({
				purchase: { id: expect.any(String) },
				redeemingForCurrentUser: true,
			})
			expect(postmark).not.toHaveBeenCalled()
		})

		it('keeps an address with a space on its own account', async () => {
			const user = (await adapter.createUser!({
				id: `space-${run}`,
				email: email('first last'),
				emailVerified: null,
			} as never)) as { id: string }
			const id = await teamCode(ON, 'Valid', 1)
			const ask = () =>
				claim(id, 'first last', COURSE, false, [], async () => user)
			const { purchase, answer } = await ask()
			expect(purchase?.userId).toBe(user.id)
			expect(answer.redeemingForCurrentUser).toBe(true)
			expect(await account('first+last')).toBeUndefined()
			expect((await ask()).answer).toEqual(NOT_READY)
		})

		it('counts a session it cannot read as signed out', async () => {
			postmark.mockResolvedValue(Response.json({}))
			await signUp()
			const { answer } = await claimAs(async () => {
				throw new Error('offline')
			})
			expect(answer).toMatchObject({
				redeemingForCurrentUser: false,
				emailSent: true,
			})
			expect(logger.error).toHaveBeenCalledWith(expect.any(Error), {
				context: 'redeem.current-user',
			})
		})

		it('asks for access even when no email was wanted', async () => {
			const { purchase, emailSent } = await claimAs(async () => null, false)
			expect(emailSent).toBeUndefined()
			expect(postmark).not.toHaveBeenCalled()
			expect(sendEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					name: FULL_PRICE_COUPON_REDEEMED_EVENT,
					data: expect.objectContaining({ purchaseId: purchase!.id }),
				}),
			)
		})

		it.each([
			[TEAM_SEAT_REDEMPTION_CREATED_EVENT, 'redeem.team-seat.inngest-send'],
			[FULL_PRICE_COUPON_REDEEMED_EVENT, 'redeem.inngest-send'],
		])('logs a failed %s', async (failing, context) => {
			sendEvent.mockImplementation(async ({ name }) => {
				if (name === failing) throw new Error('offline')
			})
			const id = await teamCode(ON, 'Valid', 3)
			const claimed = await claimAs(async () => null, true, id)
			sendEvent.mockImplementation(async () => {})
			expect(claimed.body).toContain('unable-to-send-inngest-event')
			expect(logger.error).toHaveBeenCalledWith(expect.any(Error), {
				context,
				purchaseId: expect.any(String),
				userId: expect.any(String),
				productId: COURSE,
			})
			// The seat is saved, so the next press must not promise access.
			expect(await used(id)).toBe(1)
			expect((await claim(id, 'friend')).answer).toEqual(NOT_READY)
		})

		it('emails once when the button is pressed twice at once', async () => {
			postmark.mockResolvedValue(Response.json({}))
			await signUp()
			const id = await teamCode(ON, 'Valid', 3)
			const press = () => claimAs(async () => null, true, id)
			const answers = await Promise.all([press(), press()])
			expect(answers.filter(({ purchase }) => purchase)).toHaveLength(1)
			expect(await used(id)).toBe(1)
			expect(postmark).toHaveBeenCalledTimes(1)
		})

		it.each<[string, () => Promise<Response>]>([
			['fails', () => Promise.reject(new Error('offline'))],
			['is refused', async () => new Response('{}', { status: 500 })],
			['never answers', () => new Promise(() => {})],
		])('keeps the seat when the email %s', async (how, answer) => {
			postmark.mockImplementation(answer)
			const waits = watchTheWait(how === 'never answers')
			const id = await teamCode(ON, 'Valid', 3)
			const claimed = await claim(id, 'friend', COURSE, true)
			expect(waits).toContain(EMAIL_WAIT_MS)
			expect(claimed).toMatchObject({ status: 200, emailSent: false })
			expect(claimed.purchase).toMatchObject({ redeemedBulkCouponId: id })
			expect(await used(id)).toBe(1)

			// Pressing the button again must not take another seat.
			const again = await claim(id, 'friend', COURSE, true)
			expect(again.purchase).toBeNull()
			expect(again.answer).toEqual(NOT_READY)
			expect(await used(id)).toBe(1)
			expect(postmark).toHaveBeenCalledTimes(1)
		})

		it('keeps a private free place when the email fails', async () => {
			postmark.mockRejectedValue(new Error('offline'))
			const { selector, id } = await batchCode(ON)
			const claimed = await claim(selector, 'guest', C5, true)
			expect(claimed).toMatchObject({ status: 200, emailSent: false })
			expect(claimed.purchase).not.toBeNull()
			expect(await used(id)).toBe(1)
		})

		it('says nothing about an email when no seat was taken', async () => {
			const refused = await claim(await code(OFF), 'stranger', COURSE, true)
			expect(refused.purchase).toBeNull()
			expect(refused.emailSent).toBeUndefined()
			expect(postmark).not.toHaveBeenCalled()
		})
	})

	describe('unusual addresses', () => {
		const unusual = (r: string) => ({
			dots: `first..last.${r}.@example.test`,
			'dots and capitals': `First..Last${r}@Example.test`,
			space: `first last${r}@example.test`,
			'two spaces': `first  last${r}@example.test`,
			tab: `first\tlast${r}@example.test`,
			'leading space': ` lead${r}@example.test`,
			'trailing space': `trail${r}@example.test `,
			'trailing tab': `trail-tab${r}@example.test\t`,
			'line break': `first\r\nlast${r}@example.test`,
			accent: `jos\u00e9${r}@example.test`,
			'separate accent': `jose\u0301n${r}@example.test`,
			'full width letters': `\uff4a\uff4f${r}@example.test`,
			'dotted capital i': `\u0130o${r}@example.test`,
			'no top-level domain': `first${r}@example`,
			comma: `a,b${r}@example.test`,
			brackets: `<a>${r}@example.test`,
		})
		type Kind = keyof ReturnType<typeof unusual>
		const kinds = Object.keys(unusual('')) as Kind[]

		const person = async (address: string) =>
			(await adapter.createUser!({
				id: `person-${randomUUID()}`,
				email: address,
				emailVerified: null,
			} as never)) as { id: string; email: string }
		const claimAt = (
			couponId: string,
			address: unknown,
			me: unknown = null,
			product = COURSE,
		) =>
			claim(
				couponId,
				{ address },
				product,
				false,
				[],
				async () => me as { id: string } | null,
			)
		const people = async () =>
			(await db.select({ id: schema.users.id }).from(schema.users)).length

		it.each(kinds)(
			'a personal code reaches its own account: %s',
			async (kind) => {
				const me = await person(unusual(run)[kind])
				const before = await people()
				const { purchase, answer } = await claimAt(await code(ON), me.email, me)
				expect(purchase?.userId).toBe(me.id)
				expect(answer.redeemingForCurrentUser).toBe(true)
				expect(await people()).toBe(before)
			},
		)

		it.each(kinds)(
			'a team code reaches its own account, and says so again: %s',
			async (kind) => {
				const me = await person(unusual(run)[kind])
				const id = await teamCode(ON, 'Valid', 3)
				const before = await people()
				const { purchase, answer } = await claimAt(id, me.email, me)
				expect(purchase?.userId).toBe(me.id)
				expect(answer.redeemingForCurrentUser).toBe(true)
				expect((await claimAt(id, me.email, me)).answer.error).toEqual(
					NOT_READY.error,
				)
				expect(await used(id)).toBe(1)
				expect(await people()).toBe(before)
			},
		)

		it.each(kinds)(
			'a private free code reaches its own account: %s',
			async (kind) => {
				const me = await person(unusual(run)[kind])
				const { selector, id } = await batchCode(ON)
				const before = await people()
				const { purchase } = await claimAt(selector, me.email, me, C5)
				expect(purchase).toMatchObject({ userId: me.id, couponId: id })
				expect(await people()).toBe(before)
			},
		)

		it.each(kinds)(
			'nobody else learns whether there is an account: %s',
			async (kind) => {
				const address = unusual(run)[kind]
				const id = await teamCode(ON, 'Valid', 3)
				const before = await people()
				const none = await claimAt(id, address)
				expect(none.purchase).toBeNull()
				expect(await people()).toBe(before)
				await person(address)
				expect(await claimAt(id, address)).toEqual(none)
				const other = await person(email('other'))
				expect(await claimAt(id, address, other)).toEqual(none)
				expect(await used(id)).toBe(0)
			},
		)

		it.each([
			[['a@example.test']],
			[{ a: 1 }],
			[5],
			[null],
			[true],
			[''],
			[undefined],
		])('refuses %j, whoever is signed in', async (value) => {
			const id = await teamCode(ON, 'Valid', 3)
			const before = await people()
			for (const me of [
				null,
				{ id: 'u' },
				{ id: 'u', email: null },
				{ id: 'u', email: value },
			])
				expect((await claimAt(id, value, me)).purchase).toBeNull()
			expect(await used(id)).toBe(0)
			expect(await people()).toBe(before)
		})

		it('takes only the exact spelling as your own', async () => {
			const me = await person(`jos\u00e9${run}@example.test`)
			const id = await teamCode(ON, 'Valid', 9)
			for (const spelling of [
				`${me.email} `,
				` ${me.email}`,
				`JOS\u00c9${run}@example.test`,
				`jose\u0301${run}@example.test`,
				`jose${run}@example.test`,
			])
				expect([spelling, (await claimAt(id, spelling, me)).purchase]).toEqual([
					spelling,
					null,
				])
			expect(await used(id)).toBe(0)
		})

		it('keeps an account with a space apart from one with a plus', async () => {
			const plus = await person(email('first+last'))
			const space = await person(email('first last'))
			const id = await teamCode(ON, 'Valid', 1)
			expect((await claimAt(id, plus.email, plus)).purchase?.userId).toBe(
				plus.id,
			)
			expect((await claimAt(id, space.email, space)).body).toBe(
				(await claimAt(id, email('nobody'))).body,
			)
			const another = await teamCode(ON, 'Valid', 1)
			expect(
				(await claimAt(another, space.email, space)).purchase?.userId,
			).toBe(space.id)
		})
	})

	describe('private free codes', () => {
		it('gives a place when active and none when inactive', async () => {
			const on = await batchCode(ON)
			expect((await claim(on.selector, 'guest', C5)).purchase).toMatchObject({
				couponId: on.id,
			})
			const off = await batchCode(OFF)
			const refused = await claim(off.selector, 'other', C5)
			expect(refused).toEqual(await claim(newSelector(), 'other', C5))
			expect(refused.purchase).toBeNull()
			expect(await used(off.id)).toBe(0)
			expect(await account('other')).toBeUndefined()
		})

		it('goes to a friend when someone who has a place is signed in', async () => {
			const me = (await adapter.createUser!({
				id: `owner-${run}`,
				email: email('owner'),
				emailVerified: null,
			} as never)) as { id: string }
			const claimFor = async (who: string) =>
				claim(
					(await batchCode(ON)).selector,
					who,
					C5,
					false,
					[],
					async () => me,
				)
			expect((await claimFor('owner')).purchase?.userId).toBe(me.id)
			const { purchase, answer } = await claimFor('friend')
			expect(purchase?.userId).toBe((await account('friend'))?.id)
			expect(answer.redeemingForCurrentUser).toBe(false)
		})

		it('refuses one switched off partway through a claim', async () => {
			const { selector, id } = await batchCode(ON)
			const late = await switchedOffMidway(id, 'for update', () =>
				claim(selector, 'late', C5),
			)
			expect(late.purchase).toBeNull()
			expect(await used(id)).toBe(0)
		})
	})
})
