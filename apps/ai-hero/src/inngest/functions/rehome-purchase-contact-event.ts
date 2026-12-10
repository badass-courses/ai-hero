import { db } from '@/db'
import {
	PURCHASE_OWNER_CHANGED_EVENT,
	PURCHASE_REHOME_REQUESTED_EVENT,
} from '@/inngest/events/purchase-owner'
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

async function rehomeOne(purchaseId: string, ownerUserId: string) {
	const source = await loadPurchaseOwnerSource(db, purchaseId)
	// This run holds ownerUserId's concurrency key. Writing for anyone else
	// would let a run keyed on that other owner race it, so hand off instead.
	if (source?.userId && source.userId !== ownerUserId) {
		return { status: 'owner-changed' as const, currentOwnerUserId: source.userId }
	}
	const repository = new DrizzleCaptureMarketingRepository(db)
	const outcome = await rehomePurchaseRecordedToOwner({
		repository,
		source,
		warn: log.warn,
	})
	if (outcome.status === 'written') requestBuyerProfileSync(outcome.summary)
	// Only plain data leaves the step: the summary drags Drizzle record types
	// through Inngest's Jsonify.
	if (outcome.status === 'written' || outcome.status === 'would-write') {
		return { status: outcome.status, contactIds: outcome.contactIds }
	}
	if (outcome.status === 'would-create') return { status: 'skipped' as const, reason: 'no-contact' as const }
	return { status: 'skipped' as const, reason: outcome.reason }
}

/**
 * Entry for every owner-change path: the two app transfer paths send
 * PURCHASE_TRANSFERRED_EVENT, the API transfer its twin, and the adapter's
 * direct transfers and any script send PURCHASE_OWNER_CHANGED_EVENT. None of
 * them carries the owner, so this reads the purchase's CURRENT owner and
 * forwards one request keyed on that owner (see performPurchaseRehome).
 */
export const rehomePurchaseContactEvent = inngest.createFunction(
	{
		id: 'rehome-purchase-contact-event',
		name: 'Route Purchase Owner Change',
		retries: 3,
	},
	[
		{ event: PURCHASE_TRANSFERRED_EVENT },
		{ event: PURCHASE_TRANSFERRED_API_EVENT },
		{ event: PURCHASE_OWNER_CHANGED_EVENT },
	],
	async ({ event, step }) => {
		const ownerUserId = await step.run('read current owner', async () => {
			const source = await loadPurchaseOwnerSource(db, event.data.purchaseId)
			return source?.userId ?? null
		})
		if (!ownerUserId) return { status: 'skipped' as const, reason: 'no-owner' }
		await step.sendEvent('request re-home', {
			name: PURCHASE_REHOME_REQUESTED_EVENT,
			data: { purchaseId: event.data.purchaseId, ownerUserId },
		})
		await log.info('contact_event.purchase_rehome_requested', {
			purchaseId: event.data.purchaseId,
			eventName: event.name,
		})
		return { status: 'requested' as const }
	},
)

/**
 * Writes `purchase.recorded` onto the purchase's current owner's contact.
 * Concurrency is keyed on the OWNER, limit 1, so two re-homes for one owner
 * never overlap while ensuring that owner's contact (Contact has no unique on
 * userId). Safe to run twice: one record per (purchase, owner).
 */
export const performPurchaseRehome = inngest.createFunction(
	{
		id: 'perform-purchase-rehome',
		name: 'Re-home Purchase Contact Event',
		retries: 3,
		concurrency: { key: 'event.data.ownerUserId', limit: 1 },
	},
	{ event: PURCHASE_REHOME_REQUESTED_EVENT },
	async ({ event, step }) => {
		const result = await step.run('re-home purchase.recorded', () =>
			rehomeOne(event.data.purchaseId, event.data.ownerUserId),
		)
		if (result.status === 'owner-changed') {
			await step.sendEvent('request re-home for current owner', {
				name: PURCHASE_REHOME_REQUESTED_EVENT,
				data: {
					purchaseId: event.data.purchaseId,
					ownerUserId: result.currentOwnerUserId,
				},
			})
			await log.info('contact_event.purchase_rehome_forwarded', {
				purchaseId: event.data.purchaseId,
			})
			return { status: 'forwarded' as const }
		}
		await log.info('contact_event.purchase_rehomed', {
			purchaseId: event.data.purchaseId,
			...result,
		})
		return result
	},
)

/**
 * Safety net for a move nothing announced (a direct database edit, a script
 * that forgot PURCHASE_OWNER_CHANGED_EVENT). Lists recent purchases with no
 * owner record and requests a re-home for each; the keyed function above does
 * the work, one owner at a time. Covers purchases under 14 days old only.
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
		const misses = await step.run('find purchases missing the owner fact', () =>
			findPurchasesMissingOwnerFact(db),
		)
		if (misses.length >= REHOME_RECONCILE_LIMIT) {
			await log.warn('contact_event.purchase_rehome_batch_saturated', {
				found: misses.length,
				limit: REHOME_RECONCILE_LIMIT,
			})
		}
		if (misses.length > 0) {
			await step.sendEvent(
				'request re-homes',
				misses.map(({ purchaseId, ownerUserId }) => ({
					name: PURCHASE_REHOME_REQUESTED_EVENT,
					data: { purchaseId, ownerUserId },
				})),
			)
			await log.warn('contact_event.purchase_rehome_reconciled', {
				requested: misses.length,
				purchaseIds: misses.map((miss) => miss.purchaseId),
			})
		}
		return { checked: misses.length, requested: misses.length }
	},
)
