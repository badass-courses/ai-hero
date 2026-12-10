import { db } from '@/db'
import { purchases as purchasesTable } from '@/db/schema'
import { PURCHASE_OWNER_CHANGED_EVENT } from '@/inngest/events/purchase-owner'
import { inngest } from '@/inngest/inngest.server'
import { requestBuyerProfileSync } from '@/lib/subscriber-marketing/buyer-profile-sync'
import { REPLAY_PURCHASE_STATUSES } from '@/lib/subscriber-marketing/contact-ownership-statuses'
import { DrizzleCaptureMarketingRepository } from '@/lib/subscriber-marketing/drizzle-capture-repository'
import { rehomePurchaseRecordedToOwner } from '@/lib/subscriber-marketing/purchase-owner-rehome'
import { loadPurchaseOwnerSource } from '@/lib/subscriber-marketing/purchase-owner-rehome-source'
import { log } from '@/server/logger'
import { and, gt, inArray, isNotNull, lt } from 'drizzle-orm'

import {
	PURCHASE_TRANSFERRED_API_EVENT,
	PURCHASE_TRANSFERRED_EVENT,
} from '@coursebuilder/core/events/purchase-transfer'

/** How far back the reconciler looks, and how old a purchase must be before
 * it does, so a purchase whose checkout capture is still running is left to
 * that capture. */
export const REHOME_RECONCILE_WINDOW_DAYS = 14
export const REHOME_RECONCILE_MIN_AGE_MINUTES = 30
const REHOME_RECONCILE_LIMIT = 200

async function rehomeOne(purchaseId: string) {
	const source = await loadPurchaseOwnerSource(db, purchaseId)
	const repository = new DrizzleCaptureMarketingRepository(db)
	const outcome = await rehomePurchaseRecordedToOwner({
		repository,
		source,
		warn: log.warn,
	})
	if (outcome.status === 'written') requestBuyerProfileSync(outcome.summary)
	// Only plain data leaves the step: the summary drags Drizzle record types
	// through Inngest's Jsonify.
	return outcome.status === 'written'
		? { status: 'written' as const, contactIds: outcome.contactIds }
		: outcome.status === 'would-write'
			? { status: 'written' as const, contactIds: outcome.contactIds }
			: { status: 'skipped' as const, reason: outcome.reason }
}

/**
 * Writes `purchase.recorded` onto the purchase's current owner's contact
 * after the purchase changes owner, by any path. The two app transfer paths
 * send PURCHASE_TRANSFERRED_EVENT; the adapter's direct transfers and any
 * script that moves a purchase send PURCHASE_OWNER_CHANGED_EVENT. The
 * handler reads the current owner, so the trigger only names the purchase.
 * Safe to run twice: one record per (purchase, owner).
 */
export const rehomePurchaseContactEvent = inngest.createFunction(
	{
		id: 'rehome-purchase-contact-event',
		name: 'Re-home Purchase Contact Event',
		retries: 3,
		concurrency: { key: 'event.data.purchaseId', limit: 1 },
	},
	[
		{ event: PURCHASE_TRANSFERRED_EVENT },
		{ event: PURCHASE_TRANSFERRED_API_EVENT },
		{ event: PURCHASE_OWNER_CHANGED_EVENT },
	],
	async ({ event, step }) => {
		const result = await step.run('re-home purchase.recorded', () =>
			rehomeOne(event.data.purchaseId),
		)
		await log.info('contact_event.purchase_rehomed', {
			purchaseId: event.data.purchaseId,
			eventName: event.name,
			...result,
		})
		return result
	},
)

/**
 * Safety net for a move nothing announced: a direct database edit or a
 * script that forgot to send PURCHASE_OWNER_CHANGED_EVENT. Re-runs the
 * idempotent re-home over recent purchases; one with its record already on
 * the owner's contact costs a few reads and writes nothing.
 */
export const reconcilePurchaseOwnerFacts = inngest.createFunction(
	{
		id: 'reconcile-purchase-owner-facts',
		name: 'Reconcile Purchase Owner Facts',
		retries: 1,
		concurrency: { scope: 'env', key: '"reconcile-purchase-owner-facts"', limit: 1 },
	},
	{ cron: 'TZ=UTC */30 * * * *' },
	async ({ step }) => {
		const purchaseIds = await step.run('list recent purchases', async () => {
			const now = Date.now()
			const rows = await db
				.select({ id: purchasesTable.id })
				.from(purchasesTable)
				.where(
					and(
						isNotNull(purchasesTable.userId),
						inArray(purchasesTable.status, [...REPLAY_PURCHASE_STATUSES]),
						gt(
							purchasesTable.createdAt,
							new Date(now - REHOME_RECONCILE_WINDOW_DAYS * 86_400_000),
						),
						lt(
							purchasesTable.createdAt,
							new Date(now - REHOME_RECONCILE_MIN_AGE_MINUTES * 60_000),
						),
					),
				)
				.limit(REHOME_RECONCILE_LIMIT)
			return rows.map((row) => row.id)
		})
		const written: string[] = []
		for (const purchaseId of purchaseIds) {
			const result = await step.run(`re-home ${purchaseId}`, () =>
				rehomeOne(purchaseId),
			)
			if (result.status === 'written') written.push(purchaseId)
		}
		if (written.length > 0) {
			await log.warn('contact_event.purchase_rehome_reconciled', {
				checked: purchaseIds.length,
				written: written.length,
				purchaseIds: written,
			})
		}
		return { checked: purchaseIds.length, written: written.length }
	},
)
