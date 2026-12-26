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

const state = vi.hoisted(() => ({
	db: undefined as any,
	info: vi.fn(),
	error: vi.fn(),
	list: vi.fn(),
	expire: vi.fn(),
}))
vi.mock('@/db', () => ({
	get db() {
		return state.db
	},
}))
vi.mock('@/server/logger', () => ({
	log: { info: state.info, error: state.error },
}))
vi.mock('@/coursebuilder/stripe-provider', () => ({
	stripeProvider: {
		options: {
			paymentsAdapter: {
				stripe: {
					checkout: { sessions: { list: state.list, expire: state.expire } },
				},
			},
		},
	},
}))

import { closeOtherCheckouts } from './open-checkouts'

const uri = process.env.AIH_COUPON_CLAIM_MYSQL_URL
const suite = uri ? describe : describe.skip

type Purchase = typeof schema.purchases.$inferInsert
type Metadata = Record<string, string | undefined>

suite('closing other open checkouts, real MySQL', () => {
	let pool: Pool
	let userId: string
	let productId: string
	let customer: string

	beforeAll(() => {
		const url = new URL(uri!)
		if (
			url.hostname !== '127.0.0.1' ||
			!/^\/coupon_claim.*test$/.test(url.pathname)
		)
			throw new Error('unsafe-open-checkouts-mysql-test-url')
		pool = createCouponFixturePool(uri!)
		state.db = drizzle(pool, { schema, mode: 'planetscale' })
	})
	afterAll(async () => {
		await pool?.end()
	})
	beforeEach(async () => {
		for (const mock of [state.info, state.error, state.list, state.expire])
			mock.mockReset().mockResolvedValue(undefined)
		userId = `user-${randomUUID()}`
		customer = await stripeCustomer()
		productId = await product('cohort')
	})

	async function product(type: string) {
		const id = `product-${randomUUID()}`
		await state.db
			.insert(schema.products)
			.values({ id, name: 'A course', type })
		return id
	}
	async function stripeCustomer(identifier = `cus_${randomUUID()}`) {
		await state.db.insert(schema.merchantCustomer).values({
			id: `customer-${randomUUID()}`,
			userId,
			merchantAccountId: 'account',
			identifier,
		})
		return identifier
	}
	async function buy(more: Partial<Purchase> = {}) {
		const id = `purchase-${randomUUID()}`
		await state.db.insert(schema.purchases).values({
			id,
			userId,
			productId,
			status: 'Valid',
			totalAmount: '299',
			createdAt: new Date(),
			...more,
		})
		return id
	}
	/** Payment pages the buyer left open. */
	const leaveOpen = (
		...pages: { id?: string; mode?: string; metadata?: Metadata }[]
	) =>
		state.list.mockResolvedValue({
			data: pages.map(({ metadata, ...page }) => ({
				id: 'cs_open',
				mode: 'payment',
				metadata: { userId, productId, bulk: 'false', ...metadata },
				...page,
			})),
		})
	const closed = () => state.expire.mock.calls.map(([id]) => id)

	it("closes the buyer's other pages for the same course", async () => {
		leaveOpen({}, { id: 'cs_second' })
		const purchaseId = await buy()
		expect(await closeOtherCheckouts(purchaseId)).toEqual({
			closed: ['cs_open', 'cs_second'],
		})
		expect(state.list.mock.calls.map(([query]) => query)).toEqual([
			{ customer, status: 'open', limit: 100 },
		])
		expect(closed()).toEqual(['cs_open', 'cs_second'])
		expect(state.info.mock.calls).toEqual([
			[
				'checkout.others_expired',
				{ purchaseId, checkoutSessionIds: ['cs_open', 'cs_second'] },
			],
		])
	})

	it('looks under every Stripe customer they have', async () => {
		const other = await stripeCustomer()
		await stripeCustomer('someone_not_on_stripe')
		state.list.mockImplementation(async ({ customer: asked }) => ({
			data:
				asked === other
					? [
							{
								id: 'cs_other',
								mode: 'payment',
								metadata: { userId, productId, bulk: 'false' },
							},
						]
					: [],
		}))
		expect(await closeOtherCheckouts(await buy())).toEqual({
			closed: ['cs_other'],
		})
		expect(
			state.list.mock.calls.map(([query]) => query.customer).sort(),
		).toEqual([customer, other].sort())
	})

	it.each([
		['skips a customer Stripe no longer has', 'resource_missing', ['cs_open']],
		['closes nothing yet when Stripe fails', 'rate_limit', null],
	])('%s', async (_, code, expected) => {
		const gone = await stripeCustomer()
		leaveOpen({})
		const answer = state.list.getMockImplementation()!
		state.list.mockImplementation(async (query) => {
			if (query.customer === gone)
				throw Object.assign(new Error('from Stripe'), { code })
			return answer(query)
		})
		const closing = closeOtherCheckouts(await buy())
		if (expected) expect(await closing).toEqual({ closed: expected })
		// It throws, so the job tries the whole thing again.
		else await expect(closing).rejects.toThrow('from Stripe')
		expect(closed()).toEqual(expected ?? [])
	})

	it.each([
		['a team order', { metadata: { bulk: 'true' } }],
		["one that doesn't say who it is for", { metadata: { bulk: undefined } }],
		['another product', { metadata: { productId: 'product-other' } }],
		["someone else's", { metadata: { userId: 'somebody-else' } }],
		['one opened signed out', { metadata: { userId: undefined } }],
		['a subscription', { mode: 'subscription' }],
	])('leaves %s open', async (_, page) => {
		leaveOpen(page)
		expect(await closeOtherCheckouts(await buy())).toEqual({ closed: [] })
		expect(state.expire).not.toHaveBeenCalled()
		expect(state.info).not.toHaveBeenCalled()
	})

	it.each(['upgradeFromPurchaseId', 'upgradedFromPurchaseId'])(
		'leaves a page that lifts the regional limit just bought (%s)',
		async (field) => {
			const purchaseId = await buy({ status: 'Restricted' })
			leaveOpen(
				{ id: 'cs_lift', metadata: { [field]: purchaseId } },
				{ id: 'cs_second' },
				{
					id: 'cs_regional_again',
					metadata: { [field]: purchaseId, appliedPPPStripeCouponId: 'ppp' },
				},
				{
					id: 'cs_regional_too',
					metadata: { [field]: purchaseId, accessRestriction: 'region' },
				},
			)
			await closeOtherCheckouts(purchaseId)
			expect(closed()).toEqual([
				'cs_second',
				'cs_regional_again',
				'cs_regional_too',
			])
		},
	)

	it('closes a second page that lifts a limit already lifted', async () => {
		const regional = await buy({ status: 'Restricted' })
		const full = await buy({ upgradedFromId: regional })
		leaveOpen({ metadata: { upgradeFromPurchaseId: regional } })
		expect(await closeOtherCheckouts(full)).toEqual({ closed: ['cs_open'] })
	})

	it('closes an upgrade to the course they now own', async () => {
		leaveOpen({ metadata: { upgradeFromPurchaseId: 'smaller-course' } })
		expect(await closeOtherCheckouts(await buy())).toEqual({
			closed: ['cs_open'],
		})
	})

	it('leaves pages open when the purchase was refunded already', async () => {
		leaveOpen({})
		const purchaseId = await buy({ status: 'Refunded' })
		expect(await closeOtherCheckouts(purchaseId)).toEqual({ closed: [] })
		expect(state.expire).not.toHaveBeenCalled()
	})

	it.each([
		['seats for a team', async () => buy({ bulkCouponId: 'team' })],
		['a purchase with no buyer', async () => buy({ userId: null })],
		[
			'a membership',
			async () => buy({ productId: await product('membership') }),
		],
		['a purchase it cannot find', async () => 'purchase-none'],
	])("doesn't ask Stripe after %s", async (_, sell) => {
		expect(await closeOtherCheckouts(await sell())).toEqual({ closed: [] })
		expect(state.list).not.toHaveBeenCalled()
	})

	it('closes the rest when one fails, then asks to be tried again', async () => {
		leaveOpen({ id: 'cs_just_paid' }, { id: 'cs_second' })
		state.expire.mockRejectedValueOnce(new Error('not open'))
		const purchaseId = await buy()
		await expect(closeOtherCheckouts(purchaseId)).rejects.toThrow(
			'cs_just_paid',
		)
		expect(closed()).toEqual(['cs_just_paid', 'cs_second'])
		expect(state.info).toHaveBeenCalledOnce()

		// By then Stripe no longer lists it.
		leaveOpen()
		expect(await closeOtherCheckouts(purchaseId)).toEqual({ closed: [] })
	})

	it("closes nothing when it can't tell what they own", async () => {
		leaveOpen({})
		const purchaseId = await buy()
		const read = vi
			.spyOn(state.db.query.purchases, 'findMany')
			.mockRejectedValue(new Error('down'))
		try {
			expect(await closeOtherCheckouts(purchaseId)).toEqual({ closed: [] })
		} finally {
			read.mockRestore()
		}
		expect(state.expire).not.toHaveBeenCalled()
		expect(state.error).toHaveBeenCalledOnce()
	})
})
