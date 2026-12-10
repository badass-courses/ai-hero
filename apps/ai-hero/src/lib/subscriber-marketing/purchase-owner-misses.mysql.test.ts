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
import { buildPurchaseRecordedEvent } from './lifecycle-contact-events'
import { findPurchasesMissingOwnerFact } from './purchase-owner-misses'

const serverUrl = process.env.AIH_EVERGREEN_JOURNEY_MYSQL_TEST_SERVER_URL
const makeDb = (pool: mysql.Pool) =>
	drizzle(preserveQueryResultShape(pool), { schema, mode: 'default' })
const run = promisify(execFile)

const NOW = new Date('2026-12-10T12:00:00.000Z')
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000)
const daysAgo = (d: number) => minutesAgo(d * 1440)

describe.skipIf(!serverUrl)('purchases missing the owner fact, on MySQL', () => {
	const database = createDisposableDatabaseName()
	let server: mysql.Pool | undefined
	let pool: mysql.Pool | undefined
	let db: ReturnType<typeof makeDb>

	beforeAll(async () => {
		const url = validateMySqlIntegrationServerUrl(serverUrl!)
		server = mysql.createPool(url.toString())
		await server.query(`CREATE DATABASE \`${database}\``)
		url.pathname = `/${database}`
		await run(process.execPath, ['scripts/test-mysql-schema.mjs', url.toString()])
		pool = mysql.createPool({ uri: url.toString(), timezone: 'Z' })
		db = makeDb(pool)
	}, 60_000)

	afterAll(async () => {
		try {
			await pool?.end()
			await server?.query(`DROP DATABASE IF EXISTS \`${database}\``)
		} finally {
			await server?.end()
		}
	})

	/** A purchase owned by a user whose contact is matched by `match`. */
	async function seed(
		suffix: string,
		opts: {
			createdAt: Date
			status?: string
			match: 'userId' | 'email'
			recordedOn?: 'owner' | 'someone-else' | 'none'
		},
	) {
		const userId = `user-${suffix}`
		const email = `${suffix}@example.test`
		const purchaseId = `purchase-${suffix}`
		await db.insert(schema.users).values({ id: userId, email })
		await db.insert(schema.contact).values([
			{ id: `owner-${suffix}`, userId: opts.match === 'userId' ? userId : null, email },
			{ id: `payer-${suffix}`, userId: `payer-user-${suffix}`, email: `payer-${email}` },
		])
		await db.insert(schema.purchases).values({
			id: purchaseId,
			productId: 'fixture-product',
			userId,
			status: (opts.status ?? 'Valid') as 'Valid',
			totalAmount: '10',
			createdAt: opts.createdAt,
		})
		const where = opts.recordedOn ?? 'none'
		if (where !== 'none') {
			const fact = buildPurchaseRecordedEvent(
				{
					purchaseId,
					status: 'Valid',
					productId: 'fixture-product',
					totalAmount: '10',
					purchasedAt: opts.createdAt.toISOString(),
				},
				{ source: 'ai-hero', strength: 'strong' },
				where === 'owner' ? { ownerUserId: userId } : {},
			)
			const contactId = where === 'owner' ? `owner-${suffix}` : `payer-${suffix}`
			await db.insert(schema.providerIdentity).values({
				id: `identity-${suffix}`,
				contactId,
				provider: 'ai-hero',
				externalId: `ext-${suffix}`,
				evidence: {},
			})
			await db.insert(schema.contactEvent).values({
				...fact,
				id: `event-${suffix}`,
				contactId,
				providerIdentityId: `identity-${suffix}`,
				occurredAt: opts.createdAt,
				createdAt: opts.createdAt,
			} as never)
		}
		return purchaseId
	}

	it('finds a miss, ignores a re-homed purchase, and ignores out-of-window purchases', async () => {
		const missByUser = await seed('miss-user', { createdAt: daysAgo(2), match: 'userId', recordedOn: 'someone-else' })
		const missByEmail = await seed('miss-email', { createdAt: daysAgo(3), match: 'email', recordedOn: 'someone-else' })
		const noEvent = await seed('miss-none', { createdAt: daysAgo(1), match: 'userId' })
		await seed('rehomed', { createdAt: daysAgo(2), match: 'userId', recordedOn: 'owner' })
		await seed('checkout-on-owner', { createdAt: daysAgo(2), match: 'email', recordedOn: 'owner' })
		await seed('too-new', { createdAt: minutesAgo(5), match: 'userId' })
		await seed('too-old', { createdAt: daysAgo(30), match: 'userId' })
		await seed('refunded', { createdAt: daysAgo(2), match: 'userId', status: 'Refunded' })

		const found = await findPurchasesMissingOwnerFact(db as unknown as DbExecutor, { now: NOW })

		expect(new Set(found)).toEqual(new Set([missByUser, missByEmail, noEvent]))
	})

	it('does not treat a longer purchase id as a record of a shorter one', async () => {
		const shortId = await seed('p1', { createdAt: daysAgo(2), match: 'userId' })
		await seed('p1-longer', { createdAt: daysAgo(2), match: 'userId', recordedOn: 'owner' })

		const found = await findPurchasesMissingOwnerFact(db as unknown as DbExecutor, { now: NOW })

		expect(found).toContain(shortId)
	})

	/** A bare purchase.recorded row with the given key on a contact. */
	async function recordOn(contactId: string, key: string, tag: string) {
		await db.insert(schema.providerIdentity).values({
			id: `identity-${tag}`,
			contactId,
			provider: 'ai-hero',
			externalId: `ext-${tag}`,
			evidence: {},
		})
		const fact = buildPurchaseRecordedEvent(
			{
				purchaseId: 'x',
				status: 'Valid',
				productId: 'fixture-product',
				totalAmount: '10',
				purchasedAt: daysAgo(2).toISOString(),
			},
			{ source: 'ai-hero', strength: 'strong' },
		)
		await db.insert(schema.contactEvent).values({
			...fact,
			id: `event-${tag}`,
			contactId,
			providerIdentityId: `identity-${tag}`,
			semanticIdempotencyKey: key,
			occurredAt: daysAgo(2),
			createdAt: daysAgo(2),
		} as never)
	}

	it('is still a miss when only a separate email-only contact holds the fact', async () => {
		// The owner has a userId contact (no fact) AND a NULL-userId contact with
		// their email that holds the fact. The writer resolves the userId contact.
		const id = await seed('conflict', { createdAt: daysAgo(2), match: 'userId' })
		await db.insert(schema.contact).values({
			id: 'email-only-conflict',
			userId: null,
			email: 'conflict@example.test',
		})
		await recordOn('email-only-conflict', `ai-hero:purchase.recorded:purchase:${id}`, 'conflict')

		const found = await findPurchasesMissingOwnerFact(db as unknown as DbExecutor, { now: NOW })

		expect(found).toContain(id)
	})

	it('a longer id on the SAME contact is not a record of the shorter id', async () => {
		const shortId = await seed('same', { createdAt: daysAgo(2), match: 'userId' })
		await recordOn('owner-same', `ai-hero:purchase.recorded:purchase:${shortId}2`, 'same-long')

		const found = await findPurchasesMissingOwnerFact(db as unknown as DbExecutor, { now: NOW })

		expect(found).toContain(shortId)
	})

	it('treats % and _ in an id as plain characters', async () => {
		const userId = 'user-wild'
		await db.insert(schema.users).values({ id: userId, email: 'wild@example.test' })
		await db.insert(schema.contact).values({ id: 'owner-wild', userId, email: 'wild@example.test' })
		await db.insert(schema.purchases).values({
			id: 'wild_1', productId: 'fixture-product', userId, status: 'Valid',
			totalAmount: '10', createdAt: daysAgo(2),
		})
		// 'wildX1' would match the unescaped pattern 'wild_1:%' via the wildcard.
		await recordOn('owner-wild', 'ai-hero:purchase.recorded:purchase:wildx1:owner:user-wild', 'wild')

		const found = await findPurchasesMissingOwnerFact(db as unknown as DbExecutor, { now: NOW })

		expect(found).toContain('wild_1')
	})
})
