import {
	createTableRelationsHelpers,
	extractTablesRelationalConfig,
	getTableName,
	is,
} from 'drizzle-orm'
import { MySqlTable } from 'drizzle-orm/mysql-core'
import { describe, expect, expectTypeOf, it } from 'vitest'

import * as schema from './schema'

type NewCoupon = typeof schema.coupon.$inferInsert

describe('coupon status', () => {
	it('has to be given when a coupon is saved', () => {
		// The type check enforces these two; vitest does not.
		expectTypeOf<{ id: string; status: number }>().toMatchTypeOf<NewCoupon>()
		expectTypeOf<{ id: string }>().not.toMatchTypeOf<NewCoupon>()
	})

	it('keeps one coupon table with its relations', () => {
		const names = Object.values(schema)
			.filter((value) => is(value, MySqlTable))
			.map((table) => getTableName(table as MySqlTable))
		const couponTable = getTableName(schema.coupon)
		expect(names.filter((name) => name === couponTable)).toHaveLength(1)

		const { tables } = extractTablesRelationalConfig(
			schema,
			createTableRelationsHelpers,
		)
		expect(Object.keys(tables.coupon!.relations).sort()).toEqual([
			'bulkPurchases',
			'merchantCoupon',
			'product',
			'redeemedBulkCouponPurchases',
		])
	})
})
