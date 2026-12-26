/**
 * Consent basis `purchase` with its provenance (stale-state ruling
 * 3n3ql6tzzof5s). A purchase counts only when it is verified and bound to
 * this contact: the contact's user, the same address, a purchase that is
 * still Valid or Restricted, and for a seat claim, the bulk purchase the
 * seat came from, still valid and for the same product. Nothing else
 * (an unrelated purchase, a buyer fact without a Purchase row) is proof.
 *
 * drovr learns the basis on the profile push. Until a drovr receiver that
 * persists and reads it back is proved, the profile keeps a hold, so a
 * purchase basis alone never releases a send.
 */

export type PurchaseConsentSource = 'purchase' | 'seat-claim'

export type PurchaseEvidence = {
	source: PurchaseConsentSource
	productId: string
	purchaseId: string
	/** The seat's bulk purchase, for a seat claim. */
	bulkPurchaseId?: string
	/** The original purchase (or claim) time, ISO. */
	purchasedAt: string
	userId: string
	/** The bound address, case-folded. */
	email: string
}

export type ContactPurchaseConsent = PurchaseEvidence & {
	id: string
	contactId: string
	basis: 'purchase'
	stateEventId: string
	recordedAt: string
}

/** What drovr receives on the profile push. */
export type ProfileConsent = {
	basis: 'purchase'
	source: PurchaseConsentSource
	productId: string
	purchaseId: string
	purchasedAt: string
}

/** Kept on a purchase-basis profile until the drovr receiver is proved. */
export const PURCHASE_CONSENT_UNPROVED_HOLD = 'purchase-consent-unproved'
/** A purchase-init state whose consent row is missing: fail closed. */
export const CONSENT_RECORD_MISSING_HOLD = 'consent-record-missing'
/** The consent row is bound to another user or address than the contact now has. */
export const CONSENT_IDENTITY_CHANGED_HOLD = 'consent-identity-changed'
/** The AI_ContactConsent table is not deployed here (MySQL 1146). */
export const CONSENT_SCHEMA_MISSING_HOLD = 'consent-schema-missing'

/**
 * Whether drovr is proved to persist and read back the purchase basis.
 * Deliberately a reviewed code constant, not configuration: an env value is
 * not proof (review 3n3qmwon6bep6). Flip it only in a reviewed change that
 * cites the deployed drovr receiver's persistence and readback receipts.
 * While false, purchase-basis profiles stay held and the purchase apply
 * refuses to write.
 */
export const PURCHASE_CONSENT_RECEIVER_PROVED: boolean = false

/** A structured refusal: the consent table is absent, nothing was read or written. */
export type ConsentSchemaMissing = { refusal: 'consent-schema-missing' }
export const CONSENT_SCHEMA_MISSING: ConsentSchemaMissing = {
	refusal: 'consent-schema-missing',
}
export function isConsentSchemaMissing(value: unknown): value is ConsentSchemaMissing {
	return (
		typeof value === 'object' &&
		value !== null &&
		(value as { refusal?: unknown }).refusal === 'consent-schema-missing'
	)
}

/** MySQL "table doesn't exist" (1146), directly or as a driver cause. */
export function isMissingTableError(error: unknown): boolean {
	const e = error as { errno?: number; cause?: { errno?: number } } | null
	return e?.errno === 1146 || e?.cause?.errno === 1146
}

/**
 * The consent row still names the contact's current user and address. A
 * changed user or address releases nothing: the purchase proved consent for
 * that person at that address only.
 */
export function consentStillBound(
	record: Pick<PurchaseEvidence, 'userId' | 'email'>,
	contact: { userId?: string | null; email?: string | null },
): boolean {
	const email = contact.email?.trim().toLowerCase()
	return (
		Boolean(contact.userId) &&
		record.userId === contact.userId &&
		Boolean(email) &&
		record.email === email
	)
}

const PURCHASE_INIT = /^stale-state-init:[A-Za-z0-9_-]{4,64}:purchase$/

/** A state written by the purchase-mode init, which needs its consent row. */
export function isPurchaseInitEventId(eventId: string | undefined): boolean {
	return eventId !== undefined && PURCHASE_INIT.test(eventId)
}

export function toProfileConsent(consent: PurchaseEvidence): ProfileConsent {
	return {
		basis: 'purchase',
		source: consent.source,
		productId: consent.productId,
		purchaseId: consent.purchaseId,
		purchasedAt: consent.purchasedAt,
	}
}

export type PurchaseRow = {
	id: string
	userId: string | null
	productId: string
	status: string
	createdAt: string
	bulkCouponId: string | null
	redeemedBulkCouponId: string | null
}

const VALID_STATUSES = new Set(['Valid', 'Restricted'])
const valid = (row: PurchaseRow) => VALID_STATUSES.has(row.status)
const fold = (email: string | null | undefined) =>
	email?.trim().toLowerCase() || undefined
const earliest = (a: PurchaseRow, b: PurchaseRow) =>
	a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)

export type PurchaseEvidenceRefusal =
	| 'no-linked-user'
	| 'address-mismatch'
	| 'seat-claim-unverified'
	| 'no-verified-purchase'

/**
 * Picks the proof for one contact. An own purchase wins (earliest); else a
 * seat claim whose bulk purchase is valid and for the same product
 * (earliest). Rows are the user's purchases and the claims' bulk parents.
 */
export function selectPurchaseEvidence(args: {
	contact: { userId?: string | null; email?: string | null }
	user?: { id: string; email: string | null }
	purchases: readonly PurchaseRow[]
	bulkParents: readonly PurchaseRow[]
}): PurchaseEvidence | { refusal: PurchaseEvidenceRefusal } {
	const userId = args.contact.userId
	if (!userId || !args.user || args.user.id !== userId)
		return { refusal: 'no-linked-user' }
	const email = fold(args.contact.email)
	if (!email || fold(args.user.email) !== email)
		return { refusal: 'address-mismatch' }
	const mine = args.purchases.filter((row) => row.userId === userId)
	const own = mine
		.filter((row) => !row.redeemedBulkCouponId && valid(row))
		.sort(earliest)[0]
	if (own)
		return {
			source: 'purchase',
			productId: own.productId,
			purchaseId: own.id,
			purchasedAt: own.createdAt,
			userId,
			email,
		}
	const claims = mine.filter((row) => row.redeemedBulkCouponId)
	const verified = claims
		.filter(valid)
		.map((claim) => ({
			claim,
			parent: args.bulkParents.find(
				(parent) =>
					parent.bulkCouponId === claim.redeemedBulkCouponId &&
					parent.productId === claim.productId &&
					valid(parent),
			),
		}))
		.filter((pair) => pair.parent)
		.sort((a, b) => earliest(a.claim, b.claim))[0]
	if (verified)
		return {
			source: 'seat-claim',
			productId: verified.claim.productId,
			purchaseId: verified.claim.id,
			bulkPurchaseId: verified.parent!.id,
			purchasedAt: verified.claim.createdAt,
			userId,
			email,
		}
	return {
		refusal: claims.length ? 'seat-claim-unverified' : 'no-verified-purchase',
	}
}
