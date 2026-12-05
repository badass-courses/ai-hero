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
	CONSENT_SCHEMA_MISSING,
	isMissingTableError,
	selectPurchaseEvidence,
	type ConsentSchemaMissing,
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

/** A rejected read or write on an absent consent table becomes a refusal. */
async function orSchemaMissing<T>(
	run: () => Promise<T>,
): Promise<T | ConsentSchemaMissing> {
	try {
		return await run()
	} catch (cause) {
		if (isMissingTableError(cause)) return CONSENT_SCHEMA_MISSING
		throw cause
	}
}

/** Is AI_ContactConsent deployed here? Reads one id at most. */
export async function consentSchemaReady(
	database: AiHeroDatabase,
): Promise<true | ConsentSchemaMissing> {
	return orSchemaMissing(async () => {
		await database
			.select({ id: contactConsent.id })
			.from(contactConsent)
			.limit(1)
		return true as const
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
): Promise<{ inserted: boolean } | ConsentSchemaMissing> {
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
		if (isMissingTableError(cause)) return CONSENT_SCHEMA_MISSING
		throw cause
	}
}

type ConsentRow = typeof contactConsent.$inferSelect

const toConsent = (row: ConsentRow): ContactPurchaseConsent | undefined =>
	row.basis !== 'purchase'
		? undefined
		: {
				id: row.id,
				contactId: row.contactId,
				basis: 'purchase',
				source: row.source as ContactPurchaseConsent['source'],
				productId: row.productId,
				purchaseId: row.purchaseId,
				...(row.bulkPurchaseId ? { bulkPurchaseId: row.bulkPurchaseId } : {}),
				purchasedAt: iso(row.purchasedAt),
				userId: row.userId,
				email: row.email,
				stateEventId: row.stateEventId,
				recordedAt: iso(row.recordedAt),
			}

export async function findContactConsent(
	database: AiHeroDatabase,
	contactId: string,
): Promise<ContactPurchaseConsent | undefined | ConsentSchemaMissing> {
	return orSchemaMissing(async () => {
		const [row] = await database
			.select()
			.from(contactConsent)
			.where(eq(contactConsent.contactId, contactId))
			.limit(1)
		return row ? toConsent(row) : undefined
	})
}

/**
 * The state and its consent row in one statement, so the pair checked
 * before a sync is one consistent read, never two reads a writer can
 * land between.
 */
export async function readStateAndConsent(
	database: AiHeroDatabase,
	contactId: string,
): Promise<
	| {
			state?: { id: string; lastEventId: string | null }
			consent?: ContactPurchaseConsent
	  }
	| ConsentSchemaMissing
> {
	return orSchemaMissing(async () => {
		const [row] = await database
			.select({
				stateId: contactState.id,
				lastEventId: contactState.lastEventId,
				consent: contactConsent,
			})
			.from(contactState)
			.leftJoin(contactConsent, eq(contactConsent.contactId, contactState.contactId))
			.where(eq(contactState.contactId, contactId))
			.limit(1)
		if (!row) return {}
		const consent = row.consent ? toConsent(row.consent) : undefined
		return {
			state: { id: row.stateId, lastEventId: row.lastEventId },
			...(consent ? { consent } : {}),
		}
	})
}
