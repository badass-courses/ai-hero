import type { PurchasePort } from '@coursebuilder/core/ports'

/**
 * The adapter's two direct owner changes write `purchases.userId` without any
 * transfer event: `transferPurchaseToUser` and `transferPurchasesToNewUser`
 * (a merchant customer bound to a new user). After either commits, announce
 * each purchase that moved so the owner's contact gets the purchase fact. A
 * failed announcement never fails the committed move; the reconciler covers
 * a lost one.
 */
export const purchaseOwnerChangeMethods = [
	'transferPurchaseToUser',
	'transferPurchasesToNewUser',
] as const satisfies readonly (keyof PurchasePort)[]

export type PurchaseOwnerChangeAnnouncer = {
	/**
	 * Ids of the purchases a merchant customer's charges own, read BEFORE the move.
	 *
	 * transferPurchasesToNewUser has no caller in this repo today. Before one
	 * exists, AI_MerchantCharge needs idx_MerchantCharge_on_merchantCustomerId:
	 * this lookup filters charges by merchantCustomerId and, without the index,
	 * full-scans about 22k charge rows on every call.
	 */
	purchaseIdsForMerchantCustomer(merchantCustomerId: string): Promise<string[]>
	announce(purchaseId: string, via: string): Promise<unknown>
	warn?: (event: string, fields: Record<string, unknown>) => unknown
}

export function withPurchaseOwnerChangeAnnouncement<T extends PurchasePort>(
	adapter: T,
	announcer: PurchaseOwnerChangeAnnouncer,
): T {
	const wrapped = { ...adapter }
	const announceAll = async (purchaseIds: string[], via: string) => {
		for (const purchaseId of purchaseIds) {
			try {
				await announcer.announce(purchaseId, via)
			} catch {
				try {
					await announcer.warn?.('purchase_owner_change.announce_failed', {
						purchaseId,
						via,
					})
				} catch {}
			}
		}
	}
	Object.assign(wrapped, {
		transferPurchaseToUser: async (
			...args: Parameters<T['transferPurchaseToUser']>
		) => {
			const result = await adapter.transferPurchaseToUser.apply(adapter, args)
			await announceAll([args[0].purchaseId], 'adapter.transferPurchaseToUser')
			return result
		},
		transferPurchasesToNewUser: async (
			...args: Parameters<T['transferPurchasesToNewUser']>
		) => {
			let purchaseIds: string[] = []
			try {
				purchaseIds = await announcer.purchaseIdsForMerchantCustomer(
					args[0].merchantCustomerId,
				)
			} catch {
				// The reconciler still finds the move.
			}
			const result = await adapter.transferPurchasesToNewUser.apply(
				adapter,
				args,
			)
			await announceAll(purchaseIds, 'adapter.transferPurchasesToNewUser')
			return result
		},
	})
	return wrapped
}
