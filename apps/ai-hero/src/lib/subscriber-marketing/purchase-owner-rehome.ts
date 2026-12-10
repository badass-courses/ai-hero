import type { CaptureMarketingRepository } from './capture-contact-event'
import type { ContactEventWriteRepository } from './contact-event-normalizer-preview'
import { REPLAY_PURCHASE_STATUSES } from './contact-ownership-statuses'
import {
	ensureOwnerContact,
	previewPurchaseOwnerRehomeContactEvents,
	writePurchaseOwnerRehomeContactEvents,
	type LifecycleContactEventSummary,
	type PurchaseRecordedSource,
	purchaseOwnerFactCovered,
} from './lifecycle-contact-events'

/**
 * Re-home `purchase.recorded` when a purchase changes owner.
 *
 * Checkout writes the fact onto the checkout-time buyer's contact. When the
 * purchase later moves to someone else (a completed transfer, a support
 * correction, a direct database move), that contact is not the owner's, and
 * drovr treated the real owner as a prospect. This writes the fact onto the
 * current owner's contact, matched by user id, else by an email contact that no OTHER user owns, else created (see resolveOwnerRehomeIdentity).
 *
 * It reads the purchase's CURRENT owner, so it does not matter which path moved
 * the purchase: a transfer event, the adapter's direct transfer, the
 * reconciler, or a script after a database move all call this. One record per
 * (purchase, owner): a second run writes nothing. The checkout-time record
 * stays: ContactEvents are append-only, and the payer did buy.
 */
export type PurchaseOwnerRehomeRepository = ContactEventWriteRepository &
	Pick<CaptureMarketingRepository, 'createContactAndProviderIdentity'>

export type PurchaseOwnerRehomeOutcome =
	| { status: 'written'; contactIds: string[]; summary: LifecycleContactEventSummary }
	/** Dry run: the contacts that would receive the record. */
	| { status: 'would-write'; contactIds: string[] }
	/** Dry run: the owner has no contact; apply creates one and writes the record. */
	| { status: 'would-create' }
	| {
			status: 'skipped'
			reason:
				| 'purchase-not-found'
				| 'status-not-replayable'
				| 'no-owner'
				| 'no-contact'
				| 'already-recorded'
			summary?: LifecycleContactEventSummary
	  }

/** In-process, per owner: ensure-then-write for one owner never overlaps in this process. Across processes the Inngest function's owner key does that. */
const ownerChains = new Map<string, Promise<unknown>>()
function serialisedPerOwner<T>(ownerUserId: string, work: () => Promise<T>): Promise<T> {
	const previous = ownerChains.get(ownerUserId) ?? Promise.resolve()
	const next = previous.then(work, work)
	const settled = next.catch(() => undefined)
	ownerChains.set(ownerUserId, settled)
	void settled.then(() => {
		if (ownerChains.get(ownerUserId) === settled) ownerChains.delete(ownerUserId)
	})
	return next
}

export function rehomePurchaseRecordedToOwner(args: Parameters<typeof rehomeUnserialised>[0]): Promise<PurchaseOwnerRehomeOutcome> {
	const owner = args.source?.userId
	return owner ? serialisedPerOwner(owner, () => rehomeUnserialised(args)) : rehomeUnserialised(args)
}

async function rehomeUnserialised(args: {
	repository: PurchaseOwnerRehomeRepository
	/** The purchase as it is now, with its current owner's email and name. */
	source: PurchaseRecordedSource | null
	/** Preview only: write nothing, create no contact. */
	dryRun?: boolean
	now?: string
	warn?: (event: string, fields: Record<string, unknown>) => unknown
}): Promise<PurchaseOwnerRehomeOutcome> {
	const { source, repository } = args
	if (!source) return { status: 'skipped', reason: 'purchase-not-found' }
	if (!REPLAY_PURCHASE_STATUSES.some((valid) => valid === source.status)) {
		return { status: 'skipped', reason: 'status-not-replayable' }
	}
	if (!source.userId) return { status: 'skipped', reason: 'no-owner' }

	if (args.dryRun) {
		const decisions = await previewPurchaseOwnerRehomeContactEvents({
			repository,
			rows: [source],
		})
		const eligible = decisions.filter((d) => d.status === 'eligible')
		if (eligible.length > 0) {
			return {
				status: 'would-write',
				contactIds: eligible.flatMap((d) =>
					d.status === 'eligible' ? [d.contactId] : [],
				),
			}
		}
		const recorded = decisions.some(
			(d) => d.status === 'skipped' && d.reason === 'duplicate-semantic-key',
		)
		if (
			!recorded &&
			decisions.some((d) => d.status === 'skipped' && d.reason === 'no-existing-contact')
		) {
			return { status: 'would-create' }
		}
		return {
			status: 'skipped',
			reason: recorded ? 'already-recorded' : 'no-contact',
		}
	}

	// Covered already (the same test the reconciler's SQL applies): no spare
	// contact is created for an owner whose record exists.
	if (await purchaseOwnerFactCovered(repository, source.purchaseId, source.userId, source.email)) {
		return { status: 'skipped', reason: 'already-recorded' }
	}
	await ensureOwnerContact({
		repository,
		owner: { userId: source.userId, email: source.email, name: source.name },
		now: args.now,
		warn: args.warn,
	})
	const summary = await writePurchaseOwnerRehomeContactEvents({
		repository,
		rows: [source],
		now: args.now,
	})
	if (summary.written.length > 0) {
		return {
			status: 'written',
			contactIds: summary.written.map((event) => event.contactId),
			summary,
		}
	}
	const recorded = summary.counts.skippedByReason['duplicate-semantic-key']
	return {
		status: 'skipped',
		reason: recorded ? 'already-recorded' : 'no-contact',
		summary,
	}
}
