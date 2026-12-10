import type { DbExecutor } from '@/db/client'
import { contact, contactEvent, purchases, users } from '@/db/schema'
import { and, gt, inArray, isNotNull, lt, sql } from 'drizzle-orm'

import { REPLAY_PURCHASE_STATUSES } from './contact-ownership-statuses'
import { purchaseRecordedSemanticKey } from './lifecycle-contact-events'

/** How far back the reconciler looks, and how old a purchase must be before
 * it does, so a purchase whose checkout capture is still running is left to
 * that capture. */
export const REHOME_RECONCILE_WINDOW_DAYS = 14
export const REHOME_RECONCILE_MIN_AGE_MINUTES = 30
/** Well above the window (26 rows at the time of writing; 70 ms), so a batch cannot saturate. Hitting it warns. */
export const REHOME_RECONCILE_LIMIT = 2000

/**
 * Recent purchases with no `purchase.recorded` for their CURRENT owner. Coverage
 * is decided by the fact, never by which contact the writer would pick:
 *   - an event with the exact owner key `…:purchase:<id>:owner:<userId>` exists
 *     anywhere (unique-index lookup); or
 *   - the checkout record (`…:purchase:<id>` or its `:buyer` copy) sits on any
 *     contact whose userId is the owner.
 *   - (c) only when the owner has NO contact with their userId: the checkout
 *     record or `:buyer` copy sits on a contact with userId NULL and the
 *     owner's email (trimmed, lowercased on both sides) (an ordinary buyer's email-only contact, where
 *     the writer would write anyway).
 * Nothing else counts. The writer applies the same test before it writes
 * (purchaseOwnerFactCovered), so the two cannot disagree. Exact keys only: no
 * LIKE, so no wildcard escaping.
 */
export async function findPurchasesMissingOwnerFact(
	db: Pick<DbExecutor, 'select'>,
	options: { now?: Date; limit?: number } = {},
): Promise<{ purchaseId: string; ownerUserId: string }[]> {
	const now = options.now ?? new Date()
	const newest = new Date(now.getTime() - REHOME_RECONCILE_MIN_AGE_MINUTES * 60_000)
	const oldest = new Date(now.getTime() - REHOME_RECONCILE_WINDOW_DAYS * 86_400_000)
	// semanticIdempotencyKey is stored lowercased (purchaseRecordedSemanticKey).
	const base = sql`CONCAT(${purchaseRecordedSemanticKey('')}, LOWER(${purchases.id}))`
	const rows = await db
		.select({ purchaseId: purchases.id, ownerUserId: purchases.userId })
		.from(purchases)
		.where(
			and(
				isNotNull(purchases.userId),
				inArray(purchases.status, [...REPLAY_PURCHASE_STATUSES]),
				gt(purchases.createdAt, oldest),
				lt(purchases.createdAt, newest),
				sql`NOT EXISTS (
					SELECT 1 FROM ${contactEvent}
					WHERE ${contactEvent.semanticIdempotencyKey} = CONCAT(${base}, ':owner:', LOWER(${purchases.userId}))
				)`,
				// FORCE INDEX / STRAIGHT_JOIN: Contact_userId_idx has stale
				// cardinality stats and the planner skips it otherwise.
				sql`NOT EXISTS (
					SELECT 1 FROM ${contact} FORCE INDEX (Contact_userId_idx)
					STRAIGHT_JOIN ${contactEvent}
						ON ${contactEvent.contactId} = ${contact.id}
						AND ${contactEvent.eventType} = 'purchase.recorded'
					WHERE ${contact.userId} = ${purchases.userId}
					AND ${contactEvent.semanticIdempotencyKey} IN (${base}, CONCAT(${base}, ':buyer'))
				)`,
				// (c) One exact-key probe per fact key, each starting from the fact
				// (unique-key lookup, `=` not IN, which would scan), then Contact and
				// users by primary key. Email is compared trimmed and lowercased on
				// both sides, as the writer does, so no email index is needed.
				sql`NOT EXISTS (
					SELECT 1 FROM ${contactEvent} AS emailEvent
					STRAIGHT_JOIN ${contact} AS emailContact ON emailContact.id = emailEvent.contactId
					STRAIGHT_JOIN ${users} ON ${users.id} = ${purchases.userId}
					WHERE emailEvent.semanticIdempotencyKey = ${base}
					AND emailEvent.eventType = 'purchase.recorded'
					AND emailContact.userId IS NULL
					AND LOWER(TRIM(emailContact.email)) = LOWER(TRIM(${users.email}))
					AND NOT EXISTS (
						SELECT 1 FROM ${contact} AS ownerContact FORCE INDEX (Contact_userId_idx)
						WHERE ownerContact.userId = ${purchases.userId}
					)
				)`,
				sql`NOT EXISTS (
					SELECT 1 FROM ${contactEvent} AS emailEvent
					STRAIGHT_JOIN ${contact} AS emailContact ON emailContact.id = emailEvent.contactId
					STRAIGHT_JOIN ${users} ON ${users.id} = ${purchases.userId}
					WHERE emailEvent.semanticIdempotencyKey = CONCAT(${base}, ':buyer')
					AND emailEvent.eventType = 'purchase.recorded'
					AND emailContact.userId IS NULL
					AND LOWER(TRIM(emailContact.email)) = LOWER(TRIM(${users.email}))
					AND NOT EXISTS (
						SELECT 1 FROM ${contact} AS ownerContact FORCE INDEX (Contact_userId_idx)
						WHERE ownerContact.userId = ${purchases.userId}
					)
				)`,
			),
		)
		.orderBy(purchases.createdAt)
		.limit(options.limit ?? REHOME_RECONCILE_LIMIT)
	return rows.flatMap((row) =>
		row.ownerUserId ? [{ purchaseId: row.purchaseId, ownerUserId: row.ownerUserId }] : [],
	)
}
