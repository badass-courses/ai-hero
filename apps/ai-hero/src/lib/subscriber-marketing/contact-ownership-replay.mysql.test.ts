import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/mysql2'
import mysql from 'mysql2/promise'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { DbExecutor } from '@/db/client'
import { preserveQueryResultShape } from '@/db/mysql-query-client'
import * as schema from '@/db/schema'
import {
	createDisposableDatabaseName,
	validateMySqlIntegrationServerUrl,
} from '../team-purchase-mysql-test-guard'
import { replayStoredContactOwnership } from './contact-ownership-replay-live'
import { DrizzleCaptureMarketingRepository } from './drizzle-capture-repository'
import { buildPurchaseRecordedEvent } from './lifecycle-contact-events'

const dispatch = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('./drovr-shadow-dispatch', () => ({
	dispatchDrovrShadowFactAwaited: dispatch,
	dispatchDrovrShadowFactSafely: dispatch,
}))

const serverUrl = process.env.AIH_EVERGREEN_JOURNEY_MYSQL_TEST_SERVER_URL
const makeDb = (pool: mysql.Pool) =>
	drizzle(preserveQueryResultShape(pool), { schema, mode: 'default' })
const run = promisify(execFile)

describe.skipIf(!serverUrl)('ownership replay against MySQL', () => {
	const database = createDisposableDatabaseName()
	let server: mysql.Pool | undefined
	let pool: mysql.Pool | undefined
	let db: ReturnType<typeof makeDb>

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
	}, 60_000)

	afterAll(async () => {
		try {
			await pool?.end()
			await server?.query(`DROP DATABASE IF EXISTS \`${database}\``)
		} finally {
			await server?.end()
		}
	})

	async function fixture(suffix: string) {
		const userId = `user-${suffix}`
		const contactId = `contact-${suffix}`
		const otherId = `other-${suffix}`
		const providerIdentityId = `identity-${suffix}`
		const otherIdentityId = `other-id-${suffix}`
		const email = `${suffix}@example.test`
		const repo = new DrizzleCaptureMarketingRepository(db)
		await db.insert(schema.users).values({ id: userId, email })
		await db.insert(schema.contact).values([
			{ id: contactId, userId, email },
			{ id: otherId, email: `other-${email}` },
		])
		await db.insert(schema.providerIdentity).values([
			{
				id: providerIdentityId,
				contactId,
				provider: 'ai-hero',
				externalId: userId,
				evidence: {},
			},
			{
				id: otherIdentityId,
				contactId: otherId,
				provider: 'ai-hero',
				externalId: otherId,
				evidence: {},
			},
		])
		const source = {
			purchaseId: `purchase-${suffix}`,
			status: 'Valid' as const,
			productId: 'fixture-product',
			totalAmount: '10',
			purchasedAt: '2026-10-01T00:00:00.000Z',
		}
		await db
			.insert(schema.purchases)
			.values({
				id: source.purchaseId,
				productId: source.productId,
				userId,
				status: source.status,
				totalAmount: source.totalAmount,
				createdAt: new Date(source.purchasedAt),
			})
		const fact = {
			...buildPurchaseRecordedEvent(source, {
				source: 'ai-hero',
				strength: 'strong',
			}),
			contactId,
			providerIdentityId,
		}
		const post = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) =>
				new Response(null, { status: 202 }),
		)
		return {
			fact,
			repo,
			post,
			otherId,
			otherIdentityId,
			replay: (fetcher: typeof fetch = post) =>
				replayStoredContactOwnership({
					database: db as unknown as DbExecutor,
					contactId,
					clampAt: Date.now(),
					config: {
						ingestUrl: 'https://drovr.test/events',
						apiKey: 'fixture',
						fetcher,
					},
				}),
			rows: () =>
				db
					.select()
					.from(schema.contactEvent)
					.where(
						eq(
							schema.contactEvent.semanticIdempotencyKey,
							fact.semanticIdempotencyKey,
						),
					),
		}
	}

	it('replays a purchase once and skips its acknowledged key on a retry', async () => {
		const f = await fixture('once')
		await expect(f.replay()).resolves.toBe(1)
		await expect(f.replay()).resolves.toBe(0)
		expect(f.post).toHaveBeenCalledOnce()
		expect(await f.rows()).toMatchObject([
			{
				contactId: f.fact.contactId,
				identityEvidence: {
					ownershipReplayCreated: 1,
					ownershipReplayDelivered: 1,
				},
			},
		])
	})

	it('preserves the live writer when it lands while replay is posting', async () => {
		const f = await fixture('live-wins')
		await expect(
			f.replay(async () => {
				await f.repo.createContactEvent(f.fact)
				return new Response(null, { status: 202 })
			}),
		).resolves.toBe(1)
		const rows = await f.rows()
		expect(rows).toMatchObject([
			{
				contactId: f.fact.contactId,
				identityEvidence: { ownershipReplayDelivered: 1 },
			},
		])
		expect(rows[0]?.identityEvidence).not.toHaveProperty(
			'ownershipReplayCreated',
		)
		await expect(f.replay()).resolves.toBe(0)
	})

	it('redispatches the live journey fact if replay won the unique-key race', async () => {
		const f = await fixture('replay-wins')
		await f.replay()
		dispatch.mockClear()
		await f.repo.createContactEvent({
			...f.fact,
			domainPayload: { deadlineTimeZone: 'UTC' },
		})
		expect(await f.rows()).toHaveLength(1)
		expect(dispatch).toHaveBeenCalledOnce()
		expect(dispatch).toHaveBeenCalledWith({
			kind: 'contact-event',
			event: expect.objectContaining({
				semanticIdempotencyKey: f.fact.semanticIdempotencyKey,
				domainPayload: { deadlineTimeZone: 'UTC' },
			}),
		})
	})

	it('does not mark or move a semantic-key collision on another contact', async () => {
		const f = await fixture('collision')
		await f.repo.createContactEvent({
			...f.fact,
			contactId: f.otherId,
			providerIdentityId: f.otherIdentityId,
		})
		await expect(f.replay()).resolves.toBe(1)
		expect(f.post).toHaveBeenCalledOnce()
		const rows = await f.rows()
		expect(rows).toMatchObject([{ contactId: f.otherId }])
		expect(rows[0]?.identityEvidence).not.toHaveProperty(
			'ownershipReplayDelivered',
		)
	})
})
