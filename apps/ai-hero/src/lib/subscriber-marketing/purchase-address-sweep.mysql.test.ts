import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/mysql2'
import mysql from 'mysql2/promise'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { DbExecutor } from '@/db/client'
import { preserveQueryResultShape } from '@/db/mysql-query-client'
import * as schema from '@/db/schema'
import {
	createDisposableDatabaseName,
	validateMySqlIntegrationServerUrl,
} from '../team-purchase-mysql-test-guard'
import {
	buildPurchaseRecordedEvent,
	type PurchaseRecordedSource,
} from './lifecycle-contact-events'
import type { SweepCursor } from './purchase-address-sweep'
import {
	drovrPurchaseRecordedEventsFor,
	purchaseRecordedSourceOf,
} from './drovr-purchase-resolve'
import { createPurchaseAddressSweepStore } from './purchase-address-sweep-drizzle'

const serverUrl = process.env.AIH_EVERGREEN_JOURNEY_MYSQL_TEST_SERVER_URL
const run = promisify(execFile)
const makeDb = (pool: mysql.Pool) =>
	drizzle(preserveQueryResultShape(pool), { schema, mode: 'default' })

const AT = new Date('2026-11-02T12:00:00.123Z')
/** Bought long before the window. */
const OLD = new Date('2026-02-01T00:00:00.000Z')

describe.skipIf(!serverUrl)('purchase address sweep store, on MySQL', () => {
	const database = createDisposableDatabaseName()
	let server: mysql.Pool | undefined
	let pool: mysql.Pool | undefined
	let db: ReturnType<typeof makeDb>
	let store: ReturnType<typeof createPurchaseAddressSweepStore>

	beforeAll(async () => {
		const url = validateMySqlIntegrationServerUrl(serverUrl!)
		server = mysql.createPool(url.toString())
		await server.query(`CREATE DATABASE \`${database}\``)
		url.pathname = `/${database}`
		await run(process.execPath, [
			'scripts/test-mysql-schema.mjs',
			url.toString(),
		])
		pool = mysql.createPool({ uri: url.toString(), timezone: 'Z' })
		db = makeDb(pool)
		store = createPurchaseAddressSweepStore(db as unknown as DbExecutor)

		await db.insert(schema.users).values(
			['a', 'b', 'c', 'refunded', 'moved', 'late', 'old'].map((id) => ({
				id: `user-${id}`,
				email: `${id}@example.test`,
			})),
		)
		const order = (id: string, createdAt: Date, status = 'Valid') => ({
			id: `purchase-${id}`,
			productId: 'product-s00zs',
			userId: `user-${id}`,
			status: status as 'Valid',
			totalAmount: '10',
			createdAt,
		})
		// a and b share an instant: the page boundary can fall between them.
		await db
			.insert(schema.purchases)
			.values([
				order('a', AT),
				order('b', AT),
				order('c', new Date(AT.getTime() + 1)),
				order('refunded', AT, 'Refunded'),
				order('moved', OLD),
				order('late', OLD),
				order('old', OLD),
			])
		const transfer = (id: string, completedAt: Date | null) => ({
			id: `transfer-${id}`,
			purchaseId: `purchase-${id}`,
			transferState: (completedAt ? 'COMPLETED' : 'AVAILABLE') as 'COMPLETED',
			sourceUserId: 'user-a',
			targetUserId: `user-${id}`,
			createdAt: OLD,
			completedAt,
		})
		await db
			.insert(schema.purchaseUserTransfer)
			.values([transfer('moved', AT), transfer('old', null)])
		const grant = (
			id: string,
			metadata: object,
			deletedAt?: Date,
			owner = 'a',
		) => ({
			id,
			entitlementType: 'fixture-type',
			userId: `user-${owner}`,
			sourceType: 'PURCHASE',
			sourceId: `purchase-${owner}`,
			metadata: metadata as never,
			createdAt: AT,
			deletedAt: deletedAt ?? null,
		})
		const bundle = {
			bundlePolicy: 'c5-includes-crash-course-v1',
			includedByProductId: 'product-s00zs',
		}
		await db
			.insert(schema.entitlements)
			.values([
				grant('c5_cc_live', { ...bundle, contentIds: ['workshop-2ozd9'] }),
				grant('c5_cc_dr_role', { ...bundle, discordRoleId: 'role' }),
				grant('c5_cc_gone', { ...bundle, contentIds: ['workshop-2ozd9'] }, AT),
				grant(
					'c5_cc_late',
					{ ...bundle, contentIds: ['workshop-2ozd9'] },
					undefined,
					'late',
				),
			])
		const source: PurchaseRecordedSource = {
			purchaseId: 'purchase-b',
			productId: 'product-s00zs',
			status: 'Valid',
			totalAmount: '10',
			purchasedAt: AT.toISOString(),
		}
		await db.insert(schema.contactEvent).values({
			...buildPurchaseRecordedEvent(source, {
				source: 'ai-hero',
				strength: 'strong',
			}),
			id: 'event-b',
			contactId: 'contact-b',
			providerIdentityId: 'identity-b',
			occurredAt: AT,
			createdAt: AT,
		} as never)
		await db
			.insert(schema.contact)
			.values([{ id: 'contact-b', userId: 'user-b', email: 'b@example.test' }])
	}, 60_000)

	afterAll(async () => {
		try {
			await pool?.end()
			await server?.query(`DROP DATABASE IF EXISTS \`${database}\``)
		} finally {
			await server?.end()
		}
	})

	const page = (after: SweepCursor | null, limit = 10) =>
		store.readPage({
			after,
			since: '2026-11-01T00:00:00.000Z',
			until: '2026-11-03T00:00:00.000Z',
			limit,
		})

	it('reads purchases bought, transferred or granted in the window, with their grants', async () => {
		const rows = await page(null)
		// 'old' was bought before the window and nothing happened to it since.
		expect(rows.map((row) => row.cursor.purchaseId)).toEqual([
			'purchase-late',
			'purchase-moved',
			'purchase-a',
			'purchase-b',
			'purchase-c',
		])
		expect(
			rows[2]!.facts.map(({ kind, reference, email, recordedOn }) => ({
				kind,
				reference,
				email,
				recordedOn: [...recordedOn.keys()],
			})),
		).toEqual([
			{
				kind: 'purchase',
				reference: 'ai-hero:purchase:purchase-a',
				email: 'a@example.test',
				recordedOn: [],
			},
			{
				kind: 'grant',
				reference: 'ai-hero:entitlement:c5_cc_live',
				email: 'a@example.test',
				recordedOn: [],
			},
		])
		expect([...rows[3]!.facts[0]!.recordedOn.keys()]).toEqual(['contact-b'])
		expect(rows[0]!.facts.map((fact) => fact.reference)).toEqual([
			'ai-hero:purchase:purchase-late',
			'ai-hero:entitlement:c5_cc_late',
		])
	})

	it('posts what the live path posts, byte for byte: plain, coupon, team and seat', async () => {
		const plain = {
			id: 'purchase-c',
			productId: 'product-s00zs',
			status: 'Valid',
			totalAmount: '10',
			createdAt: new Date(AT.getTime() + 1),
		}
		const shapes = {
			plain: {},
			coupon: { couponId: 'eoj-coupon:fixture' },
			team: { bulkCouponId: 'coupon-team' },
			seat: { redeemedBulkCouponId: 'coupon-team', totalAmount: '0' },
		}
		for (const [name, columns] of Object.entries(shapes)) {
			await db
				.update(schema.purchases)
				.set({
					couponId: null,
					bulkCouponId: null,
					redeemedBulkCouponId: null,
					totalAmount: '10',
					...columns,
				})
				.where(eq(schema.purchases.id, plain.id))
			const [live] = await db
				.select()
				.from(schema.purchases)
				.where(eq(schema.purchases.id, plain.id))
			// As capture-purchase-contact-event builds it.
			const checkout = drovrPurchaseRecordedEventsFor(
				{
					...purchaseRecordedSourceOf(live!),
					userId: 'user-c',
					email: 'c@example.test',
					name: 'C',
					...(name === 'coupon'
						? {
								evergreenOffer: {
									couponId: 'eoj-coupon:fixture',
									contactId: 'contact-offer',
								},
							}
						: {}),
				},
				'contact-minted',
			)
			const row = (await page(null)).find(
				({ cursor }) => cursor.purchaseId === plain.id,
			)!
			expect(
				JSON.stringify(await row.facts[0]!.eventsFor('contact-minted')),
				name,
			).toBe(JSON.stringify(checkout))
		}
	})

	it('posts a purchase that changed hands as the re-home does', async () => {
		const row = (await page(null)).find(
			({ cursor }) => cursor.purchaseId === 'purchase-moved',
		)!
		const [event] = (await row.facts[0]!.eventsFor('contact-minted')).filter(
			({ tenantId }) => tenantId === 'org-aihero',
		)
		expect(event).toMatchObject({
			idempotencyKey:
				'aihero:ai-hero:purchase.recorded:purchase:purchase-moved:owner:user-moved',
			payload: { productId: 'product-s00zs', via: 'transfer' },
		})
	})

	it('reads back only the purchases a retry names', async () => {
		const named = await store.readPage({
			after: null,
			since: '1970-01-01T00:00:00.000Z',
			until: '2026-11-03T00:00:00.000Z',
			limit: 5,
			purchaseIds: ['purchase-old', 'purchase-a', 'purchase-refunded'],
		})
		expect(named.map((row) => row.cursor.purchaseId)).toEqual([
			'purchase-old',
			'purchase-a',
		])
	})

	it('sends each fact under the live path key, to the authority directory', async () => {
		const row = (await page(null)).find(
			({ cursor }) => cursor.purchaseId === 'purchase-a',
		)
		const events = await Promise.all(
			row!.facts.map((fact) => fact.eventsFor('contact-minted')),
		)
		const authority = events
			.flat()
			.filter((event) => event.tenantId === 'org-aihero')
		expect(
			authority.map((event) => [
				event.contactId,
				event.idempotencyKey,
				(event.payload as { productId: string }).productId,
			]),
		).toEqual([
			[
				'contact-minted',
				'aihero:ai-hero:purchase.recorded:purchase:purchase-a',
				'product-s00zs',
			],
			[
				'contact-minted',
				'aihero:ai-hero:entitlement.granted:c5_cc_live',
				'product-ma254',
			],
		])
	})

	it('pages through equal instants without skipping or repeating', async () => {
		const seen: string[] = []
		let after: SweepCursor | null = null
		for (let i = 0; i < 6; i += 1) {
			const [row] = await page(after, 1)
			if (!row) break
			seen.push(row.cursor.purchaseId)
			await store.writeCursor(row.cursor)
			after = await store.readCursor()
			expect(after).toEqual(row.cursor)
		}
		expect(seen).toEqual([
			'purchase-late',
			'purchase-moved',
			'purchase-a',
			'purchase-b',
			'purchase-c',
		])
		await store.writeCursor(null)
		expect(await store.readCursor()).toBeNull()
	})

	it('sees a transfer, refund, new address or deleted grant after the page read', async () => {
		const factsOf = async (id: string) =>
			(await page(null)).find(({ cursor }) => cursor.purchaseId === id)!.facts
		const check = async (facts: Awaited<ReturnType<typeof factsOf>>) =>
			Promise.all(facts.map((fact) => fact.stillTrue()))
		const order = (set: object) =>
			db
				.update(schema.purchases)
				.set(set)
				.where(eq(schema.purchases.id, 'purchase-late'))
		const late = await factsOf('purchase-late')
		expect(await check(late)).toEqual([true, true])

		await order({ userId: 'user-b' })
		expect(await check(late)).toEqual([false, true])
		await order({ userId: 'user-late', status: 'Refunded' })
		expect(await check(late)).toEqual([false, false])
		await order({ status: 'Valid' })

		const email = (value: string) =>
			db
				.update(schema.users)
				.set({ email: value })
				.where(eq(schema.users.id, 'user-late'))
		await email('elsewhere@example.test')
		expect(await check(late)).toEqual([false, false])
		await email('late@example.test')

		await db
			.update(schema.entitlements)
			.set({ deletedAt: AT })
			.where(eq(schema.entitlements.id, 'c5_cc_late'))
		expect(await check(late)).toEqual([true, false])
	})

	it('reads contact owners, leaving out contacts only drovr has', async () => {
		expect(await store.contactOwners(['contact-b', 'contact-minted'])).toEqual(
			new Map([['contact-b', 'user-b']]),
		)
	})
})
