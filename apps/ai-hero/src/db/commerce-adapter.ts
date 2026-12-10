import { mysqlTable } from '@/db/mysql-table'
import {
	withCouponAliasConnection,
	type AcquireCouponAliasConnection,
} from '@/lib/coupon-batches/alias-connection'
import { guardC5CompSelectors } from '@/lib/coupon-batches/adapter-guard'
import { ROW_PREFIX } from '@/lib/coupon-batches/namespace'
import { withDefaultCouponInvalidation } from '@/lib/default-coupon-invalidation'
import { guardLegendGiftCouponPaths } from '@/lib/legend-gift-coupon-guard'
import { withPurchaseCountInvalidation } from '@/lib/purchase-count-invalidation'
import { withPurchaseOwnerChangeAnnouncement } from '@/lib/purchase-owner-change-announcement'
import { log } from '@/server/logger'
import { withSessionAccessBusts } from '@/server/session-access-busts'
import { DrizzleAdapter } from '@coursebuilder/adapter-drizzle'
import { and, eq, or, sql } from 'drizzle-orm'
import type { MySqlDatabase } from 'drizzle-orm/mysql-core'
import { drizzle } from 'drizzle-orm/mysql2'

import type { db, DbExecutor } from './client'
import {
	coupon,
	merchantCharge,
	organizationMemberships,
	purchases,
} from './schema'

export function createAppCommerceAdapter(
	database: typeof db,
	bustUser: (userId: string) => Promise<void>,
	acquireAliasConnection: AcquireCouponAliasConnection,
	paymentProvider?: Parameters<typeof DrizzleAdapter>[2],
) {
	const base = (executor: DbExecutor) =>
		guardLegendGiftCouponPaths(
			DrizzleAdapter<MySqlDatabase<any, any, any>>(
				executor,
				mysqlTable,
				paymentProvider,
			),
		)
	const sessionWrites = <T extends ReturnType<typeof base>>(
		adapter: T,
		executor: DbExecutor,
		bust: typeof bustUser,
	) =>
		withSessionAccessBusts(adapter, {
			bustUser: bust,
			findMembershipUserId: async (membershipId) =>
				(
					await executor.query.organizationMemberships.findFirst({
						where: eq(organizationMemberships.id, membershipId),
						columns: { userId: true },
					})
				)?.userId ?? null,
		})

	const selectors = guardC5CompSelectors(
		base(database),
		async (input) => {
			const { redeemPrivateComp } =
				await import('@/lib/coupon-batches/free-selector')
			const changedUsers = new Set<string>()
			const result = await redeemPrivateComp(database, input, (tx) =>
				// Use the same app guards and membership hooks on the locked connection.
				// The outer purchase wrapper invalidates after commit, not inside it.
				sessionWrites(base(tx), tx, async (id) => {
					changedUsers.add(id)
				}),
			)
			if (result.purchase) {
				if (result.purchase.userId) changedUsers.add(result.purchase.userId)
				// A cache failure must not make a committed single-use claim look failed.
				await Promise.allSettled(
					[...changedUsers].map(async (id) => bustUser(id)),
				)
			}
			return result
		},
		(key, signal) => withCouponAliasConnection(acquireAliasConnection, signal, async (connection) => {
			// Match with the same collation as the shared adapter, but test the
			// stored ID namespace exactly. Do not hydrate coupons or log the key.
			const [row] = await drizzle(connection)
				.select({ id: coupon.id })
				.from(coupon)
				.where(
					and(
						or(eq(coupon.id, key), eq(coupon.code, key)),
						sql`BINARY LOWER(${coupon.id}) LIKE ${`${ROW_PREFIX}%`}`,
					),
				)
				.limit(1)
			return row !== undefined
		}),
		(path, reasonCode) => log.error('coupon_batch.alias_lookup_failed', {
			path,
			reasonCode,
			aliasLookupFailures: 1,
		}),
	)
	return sessionWrites(
		withDefaultCouponInvalidation(
			withPurchaseOwnerChangeAnnouncement(
				withPurchaseCountInvalidation(selectors),
				{
					purchaseIdsForMerchantCustomer: async (merchantCustomerId) =>
						(
							await database
								.select({ id: purchases.id })
								.from(purchases)
								.innerJoin(
									merchantCharge,
									eq(purchases.merchantChargeId, merchantCharge.id),
								)
								.where(eq(merchantCharge.merchantCustomerId, merchantCustomerId))
						).map((row) => row.id),
					announce: async (purchaseId, via) => {
						// Loaded late: the Inngest client imports this adapter's world.
						const [{ inngest }, { PURCHASE_OWNER_CHANGED_EVENT }] =
							await Promise.all([
								import('@/inngest/inngest.server'),
								import('@/inngest/events/purchase-owner'),
							])
						await inngest.send({
							name: PURCHASE_OWNER_CHANGED_EVENT,
							data: { purchaseId, via },
						})
					},
					warn: log.warn,
				},
			),
		),
		database,
		bustUser,
	)
}
