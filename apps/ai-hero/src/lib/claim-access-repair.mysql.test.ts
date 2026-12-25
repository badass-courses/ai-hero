import { preserveQueryResultShape } from '@/db/mysql-query-client'
import * as schema from '@/db/schema'
import { drizzle } from 'drizzle-orm/mysql2'
import mysql, { type Pool } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { findClaimsWithoutAccess } from './claim-access-repair'

const uri = process.env.AIH_CLAIM_ACCESS_MYSQL_URL
const NOW = new Date('2026-06-10T12:00:00Z')
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)

const TABLES = {
	AI_Purchase:
		'id varchar(191) primary key, userId varchar(191), productId varchar(191), status varchar(191), totalAmount decimal(65,30), couponId varchar(191), bulkCouponId varchar(191), redeemedBulkCouponId varchar(191), createdAt timestamp(3), fields json',
	AI_User: 'id varchar(191) primary key, fields json',
	AI_Product: 'id varchar(191) primary key, type varchar(191)',
	AI_EntitlementType: 'id varchar(191) primary key, name varchar(255)',
	AI_Entitlement:
		'id varchar(191) primary key, entitlementType varchar(255), sourceType varchar(255), sourceId varchar(255), expiresAt timestamp(3) null, deletedAt timestamp(3) null',
	AI_PurchaseUserTransfer:
		'id varchar(191) primary key, purchaseId varchar(191), transferState varchar(30)',
}

describe.skipIf(!uri)('free places with no course access (MySQL)', () => {
	let pool: Pool
	const find = (id?: string) =>
		findClaimsWithoutAccess(
			drizzle(pool, { schema, mode: 'default' }) as never,
			NOW,
			id,
		)

	beforeAll(async () => {
		const { hostname, pathname } = new URL(uri!)
		if (
			!['127.0.0.1', 'localhost'].includes(hostname) ||
			pathname !== '/claim_access_test'
		)
			throw new Error('Only the local claim_access_test database is allowed')
		pool = preserveQueryResultShape(
			mysql.createPool({ uri: uri!, connectionLimit: 2, timezone: 'Z' }),
		)
		for (const [name, columns] of Object.entries(TABLES)) {
			await pool.query(`DROP TABLE IF EXISTS \`${name}\``)
			await pool.query(`CREATE TABLE \`${name}\` (${columns})`)
		}
		await pool.query(
			`INSERT INTO AI_Product VALUES ('course','self-paced'),('cohort','cohort'),('event','live')`,
		)
		await pool.query(
			`INSERT INTO AI_EntitlementType VALUES ('t-course','workshop_content_access'),('t-cohort','cohort_content_access'),('t-discord','workshop_discord_role')`,
		)
	})

	beforeEach(async () => {
		for (const name of [
			'Purchase',
			'Entitlement',
			'PurchaseUserTransfer',
			'User',
		])
			await pool.query(`DELETE FROM \`AI_${name}\``)
	})

	afterAll(async () => {
		for (const name of Object.keys(TABLES))
			await pool?.query(`DROP TABLE IF EXISTS \`${name}\``)
		await pool?.end()
	})

	const claim = (row: Record<string, unknown> = {}) =>
		pool.query('INSERT INTO AI_Purchase SET ?', [
			{
				id: 'p1',
				userId: 'u1',
				productId: 'course',
				status: 'Valid',
				totalAmount: 0,
				couponId: 'code',
				createdAt: hoursAgo(2),
				...row,
			},
		])
	const access = (row: Record<string, unknown> = {}) =>
		pool.query('INSERT INTO AI_Entitlement SET ?', [
			{
				id: 'e1',
				entitlementType: 't-course',
				sourceType: 'PURCHASE',
				sourceId: 'p1',
				...row,
			},
		])

	it('finds a code claim and a team seat, oldest first', async () => {
		await claim()
		await claim({
			id: 'p2',
			productId: 'cohort',
			couponId: null,
			redeemedBulkCouponId: 'team',
			createdAt: hoursAgo(30),
			fields: JSON.stringify({
				claimAccessRepair: { sends: 1, lastSentAt: '2026-06-09T12:00:00.000Z' },
			}),
		})
		expect(await find()).toEqual([
			{
				purchaseId: 'p2',
				userId: 'u1',
				productId: 'cohort',
				productType: 'cohort',
				redeemedBulkCouponId: 'team',
				claimedAt: '2026-06-09T06:00:00.000Z',
				sends: 1,
				lastSentAt: '2026-06-09T12:00:00.000Z',
			},
			{
				purchaseId: 'p1',
				userId: 'u1',
				productId: 'course',
				productType: 'self-paced',
				redeemedBulkCouponId: null,
				claimedAt: '2026-06-10T10:00:00.000Z',
				sends: 0,
				lastSentAt: null,
			},
		])
		expect((await find('p1')).map((c) => c.purchaseId)).toEqual(['p1'])
	})

	it.each([
		['refunded', { status: 'Refunded' }],
		['restricted', { status: 'Restricted' }],
		['banned', { status: 'Banned' }],
		['paid for', { totalAmount: 50 }],
		['a team purchase', { bulkCouponId: 'team' }],
		['bought without a code', { couponId: null }],
		['without a person', { userId: null }],
		['for a live event', { productId: 'event' }],
		['under an hour old', { createdAt: hoursAgo(0.9) }],
		['over four days old', { createdAt: hoursAgo(97) }],
	])('leaves out a place that is %s', async (_name, row) => {
		await claim(row)
		expect(await find()).toEqual([])
	})

	it.each([
		['Valid', 1],
		['Restricted', 1],
		['Refunded', 0],
		['Disputed', 0],
	])('a seat whose team purchase is %s: finds %i', async (status, count) => {
		await claim({ couponId: null, redeemedBulkCouponId: 'team' })
		// Another team's purchase says nothing about this seat.
		await claim({ id: 'other', bulkCouponId: 'other', totalAmount: 100 })
		await claim({ id: 'paid', bulkCouponId: 'team', totalAmount: 100, status })
		expect(await find()).toHaveLength(count)
		expect(await find('p1')).toHaveLength(count)
	})

	it('finds a seat when one of its team purchases still holds', async () => {
		await claim({ couponId: null, redeemedBulkCouponId: 'team' })
		for (const status of ['Refunded', 'Valid'])
			await claim({
				id: status,
				bulkCouponId: 'team',
				totalAmount: 100,
				status,
			})
		expect(await find()).toHaveLength(1)
	})

	it.each([
		['blocked from buying', { purchaseBlock: { reason: 'dispute' } }, 0],
		['not blocked', { purchaseBlock: null, other: 1 }, 1],
		['without fields', null, 1],
	])('with a person %s, finds a set number', async (_who, fields, count) => {
		await pool.query('INSERT INTO AI_User SET ?', [
			{ id: 'u1', fields: fields && JSON.stringify(fields) },
		])
		await claim()
		expect(await find()).toHaveLength(count)
	})

	it('leaves out only the blocked person, not everybody', async () => {
		await pool.query('INSERT INTO AI_User (id, fields) VALUES ?', [
			[
				['blocked', JSON.stringify({ purchaseBlock: { reason: 'dispute' } })],
				['u1', null],
			],
		])
		await claim({ id: 'p0', userId: 'blocked' })
		await claim()
		expect((await find()).map((c) => c.purchaseId)).toEqual(['p1'])
	})

	it.each([
		['live', {}],
		['removed', { deletedAt: hoursAgo(1) }],
		['expired', { expiresAt: hoursAgo(1) }],
		['cohort', { entitlementType: 't-cohort' }],
	])('leaves out a place with %s access', async (_name, row) => {
		await claim()
		await access(row)
		expect(await find()).toEqual([])
	})

	it.each([
		['a Discord role only', { entitlementType: 't-discord' }],
		['access from another purchase', { sourceId: 'p9' }],
		['a credit with the same source id', { sourceType: 'COUPON' }],
	])('still finds a place with %s', async (_name, row) => {
		await claim()
		await access(row)
		expect(await find()).toHaveLength(1)
	})

	it.each([
		['AVAILABLE', 1],
		['CANCELED', 1],
		['EXPIRED', 1],
		['INITIATED', 0],
		['VERIFIED', 0],
		['CONFIRMED', 0],
		['COMPLETED', 0],
	])('with a transfer that is %s, finds %i', async (transferState, count) => {
		await claim()
		await pool.query('INSERT INTO AI_PurchaseUserTransfer SET ?', [
			{ id: 't1', purchaseId: 'p1', transferState },
		])
		expect(await find()).toHaveLength(count)
	})
})
