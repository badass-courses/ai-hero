import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/mysql2'
import mysql from 'mysql2/promise'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { preserveQueryResultShape } from '@/db/mysql-query-client'
import * as schema from '@/db/schema'
import {
	createDisposableDatabaseName,
	validateMySqlIntegrationServerUrl,
} from '../team-purchase-mysql-test-guard'
import { recentRestrictedClaims } from './claim-marketing'
import { denyRestrictedClaim } from './drovr-claim-deny'

vi.mock('@/db', () => ({
	get db() {
		return database
	},
}))
vi.mock('@/env.mjs', () => ({
	env: {
		MARKETING_RESTRICTED_BATCH_PREFIXES: 'acme-',
		DROVR_API_BASE_URL: 'https://drovr.test',
	},
}))
vi.mock('./drovr-shadow-emitter', () => ({
	DROVR_AUTHORITY_TENANT_ID: 'org-aihero',
	drovrApiKeyForTenant: () => 'key',
}))
vi.mock('@/server/logger', () => ({ log: { warn: vi.fn(), error: vi.fn() } }))
const makeDb = (pool: mysql.Pool) =>
	drizzle(preserveQueryResultShape(pool), { schema, mode: 'default' })
let database: ReturnType<typeof makeDb>
const serverUrl = process.env.AIH_EVERGREEN_JOURNEY_MYSQL_TEST_SERVER_URL
const now = new Date('2026-10-02T12:00:00Z')
const fetcher = vi.fn(async (url: string, init: RequestInit) => {
	if (url.endsWith('/resolve_contacts'))
		return Response.json({
			results: [{ index: 0, status: 'resolved', contactId: 'current' }],
		})
	const { params } = JSON.parse(String(init.body))
	return Response.json({
		jsonrpc: '2.0',
		id: 1,
		result: {
			structuredContent: params.name === 'get_receipts'
				? { receipts: [] }
				: { rule: params.arguments },
		},
	})
})

describe.skipIf(!serverUrl)('claim marketing on disposable MySQL', () => {
	const name = createDisposableDatabaseName()
	let server: mysql.Pool | undefined
	let pool: mysql.Pool | undefined
	beforeAll(async () => {
		const url = validateMySqlIntegrationServerUrl(serverUrl!)
		server = mysql.createPool(url.toString())
		await server.query(`CREATE DATABASE \`${name}\``)
		url.pathname = `/${name}`
		await promisify(execFile)(process.execPath, [
			'scripts/test-mysql-schema.mjs',
			url.toString(),
		])
		pool = mysql.createPool({ uri: url.toString(), timezone: 'Z' })
		database = makeDb(pool)
		vi.stubGlobal('fetch', fetcher)
		vi.stubEnv('VERCEL_ENV', 'production')
		await database
			.insert(schema.users)
			.values(
				['first', 'current'].map((id) => ({ id, email: `${id}@example.test` })),
			)
		await database.insert(schema.coupon).values(
			['acme-new', 'not-acme', 'Acme-case'].map((id) => ({
				id,
				fields: { batch: id },
			})),
		)
		const order = {
			userId: 'first',
			productId: 'product',
			totalAmount: '0',
			createdAt: now,
			couponId: 'acme-new',
		}
		await database.insert(schema.purchases).values([
			{ ...order, id: 'direct' },
			{
				...order,
				id: 'bulk',
				couponId: null,
				redeemedBulkCouponId: 'acme-new',
			},
			{ ...order, id: 'issued', couponId: null, bulkCouponId: 'acme-new' },
			{ ...order, id: 'ordinary', couponId: 'not-acme' },
			{ ...order, id: 'case', couponId: 'Acme-case' },
			{
				...order,
				id: 'old',
				createdAt: new Date(now.getTime() - 31 * 86_400_000),
			},
		])
	}, 60_000)
	afterAll(async () => {
		vi.unstubAllGlobals()
		vi.unstubAllEnvs()
		try {
			await pool?.end()
			await server?.query(`DROP DATABASE IF EXISTS \`${name}\``)
		} finally {
			await server?.end()
		}
	})
	it('selects only recent claims with the exact prefix and paginates by purchase id', async () => {
		expect(await recentRestrictedClaims(now.getTime(), null)).toEqual({
			ids: ['bulk', 'direct'],
			next: null,
		})
		expect((await recentRestrictedClaims(now.getTime(), 'bulk')).ids).toEqual([
			'direct',
		])
	})
	it('resolves the transferred owner before checking journey history', async () => {
		await database
			.update(schema.purchases)
			.set({ userId: 'current' })
			.where(eq(schema.purchases.id, 'direct'))
		expect(await denyRestrictedClaim('direct')).toBe('denied')
		expect(JSON.parse(String(fetcher.mock.calls[0]?.[1].body))).toEqual({
			items: [{ email: 'current@example.test' }],
		})
		expect(
			fetcher.mock.calls.filter(
				([, init]) =>
					JSON.parse(String(init.body)).params?.name === 'get_receipts',
			),
		).toHaveLength(3)
	})
})
