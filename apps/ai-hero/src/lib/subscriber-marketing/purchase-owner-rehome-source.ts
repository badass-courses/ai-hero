import type { DbExecutor } from '@/db/client'
import { purchases as purchasesTable, users as usersTable } from '@/db/schema'
import { eq } from 'drizzle-orm'

import type { PurchaseRecordedSource } from './lifecycle-contact-events'

/**
 * The purchase as it stands now, shaped for the re-home: the CURRENT owner's
 * email and name, never the checkout-time buyer's. Null when the purchase is
 * gone. A purchase without an owner comes back with a null userId.
 */
export async function loadPurchaseOwnerSource(
	db: Pick<DbExecutor, 'query'>,
	purchaseId: string,
): Promise<PurchaseRecordedSource | null> {
	const row = await db.query.purchases.findFirst({
		where: eq(purchasesTable.id, purchaseId),
	})
	if (!row) return null
	const owner = row.userId
		? await db.query.users.findFirst({
				where: eq(usersTable.id, row.userId),
			})
		: undefined
	return {
		purchaseId: row.id,
		userId: row.userId ?? null,
		email: owner?.email ?? null,
		name: owner?.name ?? null,
		productId: row.productId,
		status: row.status,
		totalAmount: String(row.totalAmount),
		purchasedAt: new Date(row.createdAt).toISOString(),
	}
}
