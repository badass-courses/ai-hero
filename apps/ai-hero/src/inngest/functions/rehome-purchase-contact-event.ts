import { db } from '@/db'
import { PURCHASE_OWNER_CHANGED_EVENT } from '@/inngest/events/purchase-owner'
import { inngest } from '@/inngest/inngest.server'
import { requestBuyerProfileSync } from '@/lib/subscriber-marketing/buyer-profile-sync'
import { DrizzleCaptureMarketingRepository } from '@/lib/subscriber-marketing/drizzle-capture-repository'
import {
	findPurchasesMissingOwnerFact,
	REHOME_RECONCILE_LIMIT,
} from '@/lib/subscriber-marketing/purchase-owner-misses'
import { rehomePurchaseRecordedToOwner } from '@/lib/subscriber-marketing/purchase-owner-rehome'
import { loadPurchaseOwnerSource } from '@/lib/subscriber-marketing/purchase-owner-rehome-source'
import { log } from '@/server/logger'

import {
	PURCHASE_TRANSFERRED_API_EVENT,
	PURCHASE_TRANSFERRED_EVENT,
} from '@coursebuilder/core/events/purchase-transfer'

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
	return outcome.status === 'written' || outcome.status === 'would-write'
		? { status: outcome.status, contactIds: outcome.contactIds }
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
 * script that forgot to send PURCHASE_OWNER_CHANGED_EVENT. Finds recent
 * purchases whose owner's contact has no record and re-homes just those; one with its record already on
 * the owner's contact is not even listed.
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
		// Only the misses: a set-based read, so the cost is the real repairs.
		const purchaseIds = await step.run('find purchases missing the owner fact', () =>
			findPurchasesMissingOwnerFact(db),
		)
		if (purchaseIds.length >= REHOME_RECONCILE_LIMIT) {
			await log.warn('contact_event.purchase_rehome_batch_saturated', {
				found: purchaseIds.length,
				limit: REHOME_RECONCILE_LIMIT,
			})
		}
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
