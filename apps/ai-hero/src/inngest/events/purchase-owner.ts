/**
 * A purchase's owner changed by a path that does not send a transfer event:
 * the adapter's direct transfers, a support or database move, a script. The
 * handler reads the purchase's current owner, so the payload only names the
 * purchase.
 */
export const PURCHASE_OWNER_CHANGED_EVENT = 'ai-hero/purchase.owner-changed'

export type PurchaseOwnerChanged = {
	name: typeof PURCHASE_OWNER_CHANGED_EVENT
	data: {
		purchaseId: string
		/** Who moved it, for the log: a path name, never a person's details. */
		via: string
	}
}

/**
 * Internal: re-home one purchase for one owner. Every path (transfer events,
 * owner-changed, the reconciler) funnels into this so the function can take a
 * concurrency key on the OWNER, which the original events do not carry.
 */
export const PURCHASE_REHOME_REQUESTED_EVENT =
	'ai-hero/purchase.rehome-requested'

export type PurchaseRehomeRequested = {
	name: typeof PURCHASE_REHOME_REQUESTED_EVENT
	data: { purchaseId: string; ownerUserId: string }
}
