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
