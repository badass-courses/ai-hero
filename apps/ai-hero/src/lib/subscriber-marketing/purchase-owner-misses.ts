import type { DbExecutor } from '@/db/client'
import {
	contact,
	contactEvent,
	purchases,
	users,
} from '@/db/schema'
import { and, eq, gt, inArray, isNotNull, lt, sql } from 'drizzle-orm'

import { REPLAY_PURCHASE_STATUSES } from './contact-ownership-statuses'
import { purchaseRecordedSemanticKey } from './lifecycle-contact-events'

/** How far back the reconciler looks, and how old a purchase must be before
 * it does, so a purchase whose checkout capture is still running is left to
 * that capture. */
export const REHOME_RECONCILE_WINDOW_DAYS = 14
export const REHOME_RECONCILE_MIN_AGE_MINUTES = 30
export const REHOME_RECONCILE_LIMIT = 200

/**
 * Recent purchases whose CURRENT owner's contact holds no `purchase.recorded`
 * for them: the owner's contact is the one with the owner's user id, else the
 * one with the owner's email (the same order the writer resolves in). One
 * indexed read over the window; it returns only the misses, normally none, so
 * the caller spends a step on each real repair and nothing on the rest.
 *
 * A purchase's records carry its id in the semantic key: the checkout record
 * `…:purchase:<id>`, the buyer copy `…:buyer`, and the owner record `…:owner:<user>`.
 */
export async function findPurchasesMissingOwnerFact(
	db: Pick<DbExecutor, 'select'>,
	options: { now?: Date; limit?: number } = {},
): Promise<string[]> {
	const now = options.now ?? new Date()
	const newest = new Date(now.getTime() - REHOME_RECONCILE_MIN_AGE_MINUTES * 60_000)
	const oldest = new Date(now.getTime() - REHOME_RECONCILE_WINDOW_DAYS * 86_400_000)
	// semanticIdempotencyKey is stored lowercased (purchaseRecordedSemanticKey).
	const base = sql`CONCAT(${purchaseRecordedSemanticKey('')}, LOWER(${purchases.id}))`
	const rows = await db
		.select({ id: purchases.id })
		.from(purchases)
		.innerJoin(users, eq(users.id, purchases.userId))
		.where(
			and(
				isNotNull(purchases.userId),
				inArray(purchases.status, [...REPLAY_PURCHASE_STATUSES]),
				gt(purchases.createdAt, oldest),
				lt(purchases.createdAt, newest),
				sql`NOT EXISTS (
					SELECT 1 FROM ${contactEvent}
					INNER JOIN ${contact} ON ${contact.id} = ${contactEvent.contactId}
					WHERE ${contactEvent.eventType} = 'purchase.recorded'
					AND (
						${contactEvent.semanticIdempotencyKey} = ${base}
						OR ${contactEvent.semanticIdempotencyKey} LIKE CONCAT(${base}, ':%')
					)
					AND (
						${contact.userId} = ${purchases.userId}
						OR (${contact.userId} IS NULL AND LOWER(TRIM(${contact.email})) = LOWER(TRIM(${users.email})))
					)
				)`,
			),
		)
		.orderBy(purchases.createdAt)
		.limit(options.limit ?? REHOME_RECONCILE_LIMIT)
	return rows.map((row) => row.id)
}
