import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'

import * as databaseSchema from '@/db/schema'
import { preserveQueryResultShape } from '@/db/mysql-query-client'
import { drizzle } from 'drizzle-orm/mysql2'
import mysql, { type Pool } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { validateMySqlIntegrationServerUrl } from '../team-purchase-mysql-test-guard'
import { createDrizzleContactSyncStore } from './contact-sync-reconcile-drizzle'

const serverUrl = process.env.AIH_EVERGREEN_JOURNEY_MYSQL_TEST_SERVER_URL
const integration = describe.skipIf(!serverUrl)

integration('contact sync reconcile reads on MySQL', () => {
	let server: Pool | undefined
	let pool: Pool
	let name: string | undefined
	let store: ReturnType<typeof createDrizzleContactSyncStore>

	beforeAll(async () => {
		if (!serverUrl || process.env.CI !== 'true')
			throw new Error('Explicit disposable CI server required')
		const safe = validateMySqlIntegrationServerUrl(serverUrl, {
			nodeEnv: process.env.NODE_ENV,
			vercelEnv: process.env.VERCEL_ENV,
		})
		server = mysql.createPool({ uri: safe.toString(), timezone: 'Z' })
		name = `aih_contact_sync_test_${randomUUID().replaceAll('-', '')}`
		await server.query(
			`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
		)
		const target = new URL(safe)
		target.pathname = `/${name}`
		pool = mysql.createPool({
			uri: target.toString(),
			timezone: 'Z',
			multipleStatements: true,
		})
		const acquire = pool.getConnection.bind(pool)
		pool.getConnection = (async () =>
			preserveQueryResultShape(await acquire())) as typeof pool.getConnection
		for (const migration of [
			'20260504_ai_hero_subscriber_marketing_gate_a.sql',
			'20260926_ai_hero_contact_sync.sql',
			'20260926_ai_hero_link_anchor_issued_at_index.sql',
			'20260926_ai_hero_contact_profile_hash.sql',
		])
			await pool.query(
				await fs.readFile(
					new URL(`../../db/migrations/${migration}`, import.meta.url),
					'utf8',
				),
			)
		store = createDrizzleContactSyncStore(
			drizzle(pool, { schema: databaseSchema, mode: 'default' }),
		)
	})

	afterAll(async () => {
		await pool?.end()
		if (server && name) await server.query(`DROP DATABASE \`${name}\``)
		await server?.end()
	})

	beforeEach(async () => {
		await pool.query('DELETE FROM AI_ContactEvent')
		await pool.query('DELETE FROM AI_ValuePathLinkAnchor')
		await pool.query('DELETE FROM AI_ContactSyncCursor')
	})

	const contactEvent = (
		id: string,
		contactId: string,
		occurredAt: string,
		eventType = 'skills-newsletter.subscribed',
		createdAt = occurredAt,
		payloadSummary = '{}',
	) =>
		pool.query(
			`INSERT INTO AI_ContactEvent (id, contactId, providerIdentityId, provider, providerEventId, providerReference, eventType, semanticIdempotencyKey, privacyLevel, identityEvidence, payloadSummary, schemaVersion, occurredAt, createdAt)
			 VALUES (?, ?, 'pi', 'kit', ?, 'ref', ?, ?, 'internal', '{}', ?, 1, ?, ?)`,
			[id, contactId, id, eventType, `key:${id}`, payloadSummary, occurredAt, createdAt],
		)

	it('never scans a stop the drovr suppression pull wrote: the loop guard', async () => {
		const keywords = (source: string) =>
			JSON.stringify({
				summary: 'opt-out',
				keywords: ['contact-unsubscribed', 'preference-newsletter', source],
			})
		const at = '2026-11-08 02:15:10'
		await contactEvent('drovr', 'c1', at, 'contact.unsubscribed', at, keywords('source-drovr-suppression:unsubscribed'))
		await contactEvent('drovr-b', 'c5', at, 'contact.bounced', at, keywords('source-drovr-suppression:bounced'))
		await contactEvent('kit', 'c2', at, 'contact.unsubscribed', at, keywords('source-kit-webhook:subscriber.unsubscribed'))
		await contactEvent('bare', 'c3', at, 'contact.unsubscribed', at, '{}')
		// Another type carrying the keyword is still a change.
		await contactEvent('other', 'c4', at, 'skills-newsletter.subscribed', at, keywords('source-drovr-suppression:unsubscribed'))
		const window = {
			after: '2026-11-08T02:00:00.000Z',
			through: '2026-11-08T03:00:00.000Z',
			limit: 10,
		}
		const fresh = await store.scanChanges({ scope: 'fresh', ...window })
		expect(fresh.map((row) => row.id).sort()).toEqual(['bare', 'kit', 'other'])
		const late = await store.scanChanges({
			scope: 'overlap',
			...window,
			writtenAfter: '2026-11-08T02:00:00.000Z',
			lateCursor: {},
		})
		expect(late.map((row) => row.id).sort()).toEqual(['bare', 'kit', 'other'])
	})

	it('never offers a metrics-only confirmation to fresh or late contact sync', async () => {
		const at = '2026-11-08 02:15:10'
		await contactEvent('fact', 'confirmed-only', at, 'skills-newsletter.confirmed', '2026-11-08 02:31:00')
		await contactEvent('change', 'actual-change', at)
		const window = { after: '2026-11-08T02:00:00Z', through: '2026-11-08T02:30:00Z', limit: 10 }
		const fresh = await store.scanChanges({ scope: 'fresh', ...window })
		expect(fresh.map(row => row.id)).toEqual(['change'])
		await expect(store.scanChanges({ scope: 'overlap', ...window, writtenAfter: window.through, lateCursor: {} })).resolves.toEqual([])
	})

	it('scans operational event types after the start and through the end, in (occurredAt, id) order, one past the limit', async () => {
		await contactEvent('e0', 'c0', '2026-09-26 16:40:00') // == after: excluded
		await contactEvent('e2', 'c2', '2026-09-26 17:10:00')
		await contactEvent(
			'e1',
			'c1',
			'2026-09-26 17:10:00',
			'contact.unsubscribed',
		)
		await contactEvent('e3', 'c3', '2026-09-26 17:58:00') // == through: included
		await contactEvent('e4', 'c4', '2026-09-26 17:58:01') // after through
		await expect(
			store.scanChanges({
				scope: 'fresh',
				after: '2026-09-26T16:40:00.000Z',
				through: '2026-09-26T17:58:00.000Z',
				limit: 5000,
			}),
		).resolves.toEqual([
			{
				id: 'e1',
				contactId: 'c1',
				eventType: 'contact.unsubscribed',
				occurredAt: '2026-09-26T17:10:00.000Z',
			},
			{
				id: 'e2',
				contactId: 'c2',
				eventType: 'skills-newsletter.subscribed',
				occurredAt: '2026-09-26T17:10:00.000Z',
			},
			{
				id: 'e3',
				contactId: 'c3',
				eventType: 'skills-newsletter.subscribed',
				occurredAt: '2026-09-26T17:58:00.000Z',
			},
		])
		const limited = await store.scanChanges({
			scope: 'fresh',
			after: '2026-09-26T16:40:00.000Z',
			through: '2026-09-26T17:58:00.000Z',
			limit: 1,
		})
		expect(limited.map((row) => row.id)).toEqual(['e1', 'e2'])
	})

	it('finds only late writes behind the watermark: written after it, under an old occurredAt', async () => {
		// Claimed by the previous run: written before the watermark.
		await contactEvent(
			'seen',
			'c1',
			'2026-09-26 17:10:00',
			'kit.message',
			'2026-09-26 17:10:00',
		)
		// Written after the watermark with an old occurredAt: a late write.
		await contactEvent(
			'late',
			'c2',
			'2026-09-26 17:20:00',
			'kit.message',
			'2026-09-26 17:45:00',
		)
		// A day late: a confirmation reconciler re-entry.
		await contactEvent(
			'day-late',
			'c3',
			'2026-09-25 18:00:00',
			'kit.message',
			'2026-09-26 17:50:00',
		)
		const rows = await store.scanChanges({
			scope: 'overlap',
			after: '2026-09-24T17:40:00.000Z',
			through: '2026-09-26T17:40:00.000Z',
			writtenAfter: '2026-09-26T17:40:00.000Z',
			limit: 5000,
		})
		expect(rows.map((row) => row.id)).toEqual(['day-late', 'late'])
	})

	it("finds a late write stored in the watermark's own second (createdAt has no fraction)", async () => {
		// The watermark carries milliseconds; createdAt is whole seconds.
		await contactEvent(
			'same-second',
			'c4',
			'2026-09-26 17:20:00',
			'kit.message',
			'2026-09-26 17:40:03',
		)
		const rows = await store.scanChanges({
			scope: 'overlap',
			after: '2026-09-24T17:40:00.000Z',
			through: '2026-09-26T17:40:03.417Z',
			writtenAfter: '2026-09-26T17:40:03.417Z',
			limit: 5000,
		})
		expect(rows.map((row) => row.id)).toContain('same-second')
	})

	it('drains late writes in (createdAt, id) order, past the late cursor in the query', async () => {
		const late = (id: string, createdAt: string) =>
			contactEvent(
				id,
				`contact-${id}`,
				'2026-10-30 06:45:22',
				'newsletter.old-sequence.exit-confirmed',
				createdAt,
			)
		await late('b', '2026-10-30 07:19:55')
		await late('a', '2026-10-30 07:19:55')
		await late('c', '2026-10-30 07:19:56')
		// Written before the watermark: claimed, never late.
		await late('seen', '2026-10-30 07:00:00')
		const window = {
			scope: 'overlap' as const,
			after: '2026-10-28T07:13:02.343Z',
			through: '2026-10-30T07:13:02.343Z',
			writtenAfter: '2026-10-30T07:13:02.343Z',
			limit: 5000,
		}
		const all = await store.scanChanges({ ...window, lateCursor: {} })
		expect(all.map((row) => [row.id, row.createdAt])).toEqual([
			['a', '2026-10-30T07:19:55.000Z'],
			['b', '2026-10-30T07:19:55.000Z'],
			['c', '2026-10-30T07:19:56.000Z'],
		])
		const past = await store.scanChanges({
			...window,
			lateCursor: { after: { createdAt: '2026-10-30T07:19:55.000Z', id: 'a' } },
		})
		expect(past.map((row) => row.id)).toEqual(['b', 'c'])
	})

	it('bounds the late scan on the occurredAt index', async () => {
		const [plan] = await pool.query(
			"EXPLAIN SELECT id FROM AI_ContactEvent WHERE occurredAt > '2026-10-28 07:13:02' AND occurredAt <= '2026-10-30 07:13:02' AND createdAt >= '2026-10-30 07:13:02' AND (createdAt > '2026-10-30 07:19:55' OR (createdAt = '2026-10-30 07:19:55' AND id > 'a')) ORDER BY createdAt, id LIMIT 5001",
		)
		expect((plan as { key: string | null }[])[0]?.key).toBe(
			'ContactEvent_occurredAt_idx',
		)
	})

	it('keeps the late cursor in its own row, and clears it', async () => {
		await store.writeWatermark(
			'2026-10-30T07:13:02.343Z',
			'2026-10-30T07:15:01.000Z',
		)
		await expect(store.readLateCursor()).resolves.toBeUndefined()
		const cursor = {
			after: { createdAt: '2026-10-30T07:19:55.000Z', id: 'a' },
			failing: { contactId: 'contact-b', runs: 1 },
		}
		await store.writeLateCursor(cursor)
		await expect(store.readLateCursor()).resolves.toEqual(cursor)
		await store.writeLateCursor({ after: cursor.after })
		await expect(store.readLateCursor()).resolves.toEqual({
			after: cursor.after,
		})
		await store.writeLateCursor(undefined)
		await expect(store.readLateCursor()).resolves.toBeUndefined()
		await expect(store.readWatermark()).resolves.toBe(
			'2026-10-30T07:13:02.343Z',
		)
	})

	it('rides the occurredAt and issuedAt indexes', async () => {
		const [scanPlan] = await pool.query(
			"EXPLAIN SELECT id FROM AI_ContactEvent WHERE occurredAt > '2026-09-26 16:40:00' AND occurredAt <= '2026-09-26 17:58:00' ORDER BY occurredAt, id LIMIT 5001",
		)
		expect((scanPlan as { key: string | null }[])[0]?.key).toBe(
			'ContactEvent_occurredAt_idx',
		)
		const [rotationPlan] = await pool.query(
			"EXPLAIN SELECT contactId FROM AI_ValuePathLinkAnchor WHERE issuedAt > '2026-06-28 17:40:00.000' AND issuedAt <= '2026-06-28 17:58:00.000' GROUP BY contactId",
		)
		expect((rotationPlan as { key: string | null }[])[0]?.key).toBe(
			'ValuePathLinkAnchor_issuedAt_idx',
		)
	})

	it('finds the contacts whose links reached a 90-day step inside the window', async () => {
		const anchor = (contactId: string, issuedAt: string, email = 'email-2') =>
			pool.query(
				`INSERT INTO AI_ValuePathLinkAnchor (anchorKey, contactId, valuePathSlug, emailResourceId, fingerprint, issuedAt, expiresAt)
				 VALUES (?, ?, 'ai-hero-skills-workflow', ?, 'f', ?, ?)`,
				[
					`${contactId}:${email}:${issuedAt}`,
					contactId,
					`ai-hero-skills-workflow.${email}`,
					issuedAt,
					issuedAt,
				],
			)
		await anchor('rot-90', '2026-06-28 17:50:00.000') // 90 d before the window
		await anchor('rot-90', '2026-06-28 17:51:00.000', 'email-3') // same contact
		await anchor('rot-180', '2026-03-30 17:45:00.000') // 180 d
		await anchor('edge-out', '2026-06-28 17:40:00.000') // == after - 90 d: out
		await anchor('fresh', '2026-09-26 17:50:00.000') // first window
		// Six steps (540 d) back: no fixed cap on how old an anchor may be.
		await anchor('rot-540', '2025-04-04 17:55:00.000')
		const window = {
			after: '2026-09-26T17:40:00.000Z',
			through: '2026-09-26T17:58:00.000Z',
		}
		// Each with the instant its step fell, earliest per contact, in order.
		await expect(
			store.rotatedContacts({ ...window, limit: 10 }),
		).resolves.toEqual([
			{ contactId: 'rot-180', at: '2026-09-26T17:45:00.000Z' },
			{ contactId: 'rot-90', at: '2026-09-26T17:50:00.000Z' },
			{ contactId: 'rot-540', at: '2026-09-26T17:55:00.000Z' },
		])
		// At most limit + 1, so the reconcile can see it overflowed.
		await expect(
			store.rotatedContacts({ ...window, limit: 0 }),
		).resolves.toEqual([
			{ contactId: 'rot-180', at: '2026-09-26T17:45:00.000Z' },
		])
	})

	it('returns a rotation tie whole, even past the limit (a batch issued at one instant)', async () => {
		for (const contactId of ['t1', 't2', 't3'])
			await pool.query(
				`INSERT INTO AI_ValuePathLinkAnchor (anchorKey, contactId, valuePathSlug, emailResourceId, fingerprint, issuedAt, expiresAt)
				 VALUES (?, ?, 'ai-hero-skills-workflow', 'ai-hero-skills-workflow.email-1', 'f', '2026-06-28 17:50:00.123', '2026-06-28 17:50:00.123')`,
				[`tie:${contactId}`, contactId],
			)
		const rows = await store.rotatedContacts({
			after: '2026-09-26T17:40:00.000Z',
			through: '2026-09-26T17:58:00.000Z',
			limit: 1,
		})
		expect(rows.map((row) => row.contactId).sort()).toEqual(['t1', 't2', 't3'])
		expect(new Set(rows.map((row) => row.at))).toEqual(
			new Set(['2026-09-26T17:50:00.123Z']),
		)
	})

	it('reads no watermark at first, then only ever moves it forward', async () => {
		await expect(store.readWatermark()).resolves.toBeUndefined()
		await store.writeWatermark(
			'2026-09-26T17:58:00.000Z',
			'2026-09-26T18:00:01.000Z',
		)
		await expect(store.readWatermark()).resolves.toBe(
			'2026-09-26T17:58:00.000Z',
		)
		// A slower, older run must not move it back.
		await store.writeWatermark(
			'2026-09-26T17:43:00.000Z',
			'2026-09-26T18:00:02.000Z',
		)
		await expect(store.readWatermark()).resolves.toBe(
			'2026-09-26T17:58:00.000Z',
		)
		await store.writeWatermark(
			'2026-09-26T18:13:00.000Z',
			'2026-09-26T18:15:01.000Z',
		)
		await expect(store.readWatermark()).resolves.toBe(
			'2026-09-26T18:13:00.000Z',
		)
	})
})
