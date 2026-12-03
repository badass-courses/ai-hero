import {
	contact,
	contactConsent,
	contactState,
	purchases,
	users,
} from '@/db/schema'
import { isMysqlDuplicateEntryError } from '@/lib/mysql-primary-key-retry'
import { eq, inArray } from 'drizzle-orm'

import {
	selectPurchaseEvidence,
	type ContactPurchaseConsent,
	type PurchaseEvidence,
	type PurchaseEvidenceRefusal,
	type PurchaseRow,
} from './contact-consent'
import type { ContactState } from './types'

// The same shape the capture repository takes (DrizzleCaptureMarketingRepository).
type AiHeroDatabase = any

const iso = (value: Date | string | null | undefined) =>
	value instanceof Date ? value.toISOString() : (value ?? '')

const toPurchaseRow = (row: {
	id: string
	userId: string | null
	productId: string
	status: string
	createdAt: Date | string | null
	bulkCouponId: string | null
	redeemedBulkCouponId: string | null
}): PurchaseRow => ({ ...row, createdAt: iso(row.createdAt) })

const purchaseFields = {
	id: purchases.id,
	userId: purchases.userId,
	productId: purchases.productId,
	status: purchases.status,
	createdAt: purchases.createdAt,
	bulkCouponId: purchases.bulkCouponId,
	redeemedBulkCouponId: purchases.redeemedBulkCouponId,
}

/** The verified purchase bound to this contact's user and address, or why not. */
export async function findPurchaseEvidence(
	database: AiHeroDatabase,
	contactId: string,
): Promise<PurchaseEvidence | { refusal: PurchaseEvidenceRefusal }> {
	const [row] = await database
		.select({ userId: contact.userId, email: contact.email })
		.from(contact)
		.where(eq(contact.id, contactId))
		.limit(1)
	if (!row?.userId) return { refusal: 'no-linked-user' }
	const [user] = await database
		.select({ id: users.id, email: users.email })
		.from(users)
		.where(eq(users.id, row.userId))
		.limit(1)
	const mine: PurchaseRow[] = (
		await database
			.select(purchaseFields)
			.from(purchases)
			.where(eq(purchases.userId, row.userId))
	).map(toPurchaseRow)
	const couponIds: string[] = [
		...new Set(
			mine
				.map((p) => p.redeemedBulkCouponId)
				.filter((id): id is string => Boolean(id)),
		),
	]
	const bulkParents: PurchaseRow[] = couponIds.length
		? (
				await database
					.select(purchaseFields)
					.from(purchases)
					.where(inArray(purchases.bulkCouponId, couponIds))
			).map(toPurchaseRow)
		: []
	return selectPurchaseEvidence({
		contact: row,
		user,
		purchases: mine,
		bulkParents,
	})
}

/**
 * One transaction: the ContactState and its consent row, both insert-if-
 * absent on their contactId unique keys. If either exists, both roll back
 * and `inserted` is false: a concurrent writer's state stands untouched.
 */
export async function insertStateWithPurchaseConsentIfAbsent(
	database: AiHeroDatabase,
	state: ContactState,
	consent: ContactPurchaseConsent,
): Promise<{ inserted: boolean }> {
	try {
		await database.transaction(async (tx: AiHeroDatabase) => {
			await tx.insert(contactState).values({
				...state,
				confidence: state.confidence.toString(),
				updatedAt: new Date(state.updatedAt),
			})
			await tx.insert(contactConsent).values({
				...consent,
				bulkPurchaseId: consent.bulkPurchaseId ?? null,
				purchasedAt: new Date(consent.purchasedAt),
				recordedAt: new Date(consent.recordedAt),
			})
		})
		return { inserted: true }
	} catch (cause) {
		if (isMysqlDuplicateEntryError(cause)) return { inserted: false }
		throw cause
	}
}

export async function findContactConsent(
	database: AiHeroDatabase,
	contactId: string,
): Promise<ContactPurchaseConsent | undefined> {
	const [row] = await database
		.select()
		.from(contactConsent)
		.where(eq(contactConsent.contactId, contactId))
		.limit(1)
	if (!row || row.basis !== 'purchase') return undefined
	return {
		id: row.id,
		contactId: row.contactId,
		basis: 'purchase',
		source: row.source,
		productId: row.productId,
		purchaseId: row.purchaseId,
		...(row.bulkPurchaseId ? { bulkPurchaseId: row.bulkPurchaseId } : {}),
		purchasedAt: iso(row.purchasedAt),
		userId: row.userId,
		email: row.email,
		stateEventId: row.stateEventId,
		recordedAt: iso(row.recordedAt),
	}
}
