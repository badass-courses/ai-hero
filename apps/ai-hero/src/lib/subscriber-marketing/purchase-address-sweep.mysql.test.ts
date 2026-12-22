import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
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
import { createPurchaseAddressSweepStore } from './purchase-address-sweep-drizzle'

const serverUrl = process.env.AIH_EVERGREEN_JOURNEY_MYSQL_TEST_SERVER_URL
const run = promisify(execFile)
const makeDb = (pool: mysql.Pool) =>
	drizzle(preserveQueryResultShape(pool), { schema, mode: 'default' })

const AT = new Date('2026-11-02T12:00:00.123Z')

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

		await db
			.insert(schema.users)
			.values(
				['a', 'b', 'c', 'refunded'].map((id) => ({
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
			])
		const grant = (id: string, metadata: object, deletedAt?: Date) => ({
			id,
			entitlementType: 'fixture-type',
			userId: 'user-a',
			sourceType: 'PURCHASE',
			sourceId: 'purchase-a',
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
				grant(
					'c5_cc_gone',
					{ ...bundle, contentIds: ['workshop-2ozd9'] },
					AT,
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

	it('reads live purchases with their live included grants and holders', async () => {
		const rows = await page(null)
		expect(rows.map((row) => row.cursor.purchaseId)).toEqual([
			'purchase-a',
			'purchase-b',
			'purchase-c',
		])
		expect(
			rows[0]!.facts.map(({ kind, reference, email, holders }) => ({
				kind,
				reference,
				email,
				holders: [...holders],
			})),
		).toEqual([
			{
				kind: 'purchase',
				reference: 'ai-hero:purchase:purchase-a',
				email: 'a@example.test',
				holders: [],
			},
			{
				kind: 'grant',
				reference: 'ai-hero:entitlement:c5_cc_live',
				email: 'a@example.test',
				holders: [],
			},
		])
		expect([...rows[1]!.facts[0]!.holders]).toEqual(['contact-b'])
	})

	it('sends each fact under the live path key, to the authority directory', async () => {
		const [row] = await page(null, 1)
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
		for (let i = 0; i < 4; i += 1) {
			const [row] = await page(after, 1)
			if (!row) break
			seen.push(row.cursor.purchaseId)
			await store.writeCursor(row.cursor)
			after = await store.readCursor()
			expect(after).toEqual(row.cursor)
		}
		expect(seen).toEqual(['purchase-a', 'purchase-b', 'purchase-c'])
		await store.writeCursor(null)
		expect(await store.readCursor()).toBeNull()
	})

	it('reads contact owners, leaving out contacts only drovr has', async () => {
		expect(await store.contactOwners(['contact-b', 'contact-minted'])).toEqual(
			new Map([['contact-b', 'user-b']]),
		)
	})
})
