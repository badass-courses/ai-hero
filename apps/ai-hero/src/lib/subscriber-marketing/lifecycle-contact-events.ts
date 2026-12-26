import type { CaptureMarketingRepository } from './capture-contact-event'
import {
	COHORT_UPDATES_STOPPED_KIT_TAG_ID,
	LAST_COHORT_MAIL_SCOPE,
} from '@/coursebuilder/email-preferences'
import { CONTACT_RESUBSCRIBED_EVENT_TYPE } from './contact-stop-rule'
import type {
	ContactEventPreviewRepository,
	ContactEventWriteRepository,
} from './contact-event-normalizer-preview'
import {
	readCoursePayload,
	restoreEmailCourseEntryPayload,
	type DeadlineTimeZoneEvidence,
} from './course-sequence-exhaustion'
import {
	CONTACT_EVENT_SCHEMA_VERSION,
	type ContactEventRecord,
	type ContactIdentityEvidence,
	type ContactRecord,
	type NormalizedContactEvent,
	type ProviderIdentityRecord,
} from './types'

/**
 * Lifecycle Contact Events: purchase.recorded and contact.unsubscribed.
 *
 * These land in the ContactEvent log so history replays (drovr shadow parity)
 * can see that a contact bought or opted out instead of over-planning emails
 * for them. They follow the content-read/shortlink preview-write pattern:
 * direct ContactEvent writes against existing contacts only, with no
 * classifier, no ContactState mutation, and no side-effect intents.
 */

export type PurchaseRecordedSource = {
	purchaseId: string
	/** A restricted claim records ownership without starting the newsletter. */
	suppressNewsletterBirth?: boolean
	userId?: string | null
	email?: string | null
	name?: string | null
	productId: string
	status: string
	totalAmount: string | number
	/** ISO timestamp from the Purchase row's createdAt. */
	purchasedAt: string
	/** Captured at course entry when the purchase path can recover it. */
	deadlineTimeZone?: DeadlineTimeZoneEvidence
	/**
	 * The evergreen coupon this purchase redeemed, read from the coupon row.
	 * The coupon names the contact the offer was pitched to, which can differ
	 * from the contact behind the buyer's user (row 194).
	 */
	evergreenOffer?: EvergreenOfferRedemption
}

export type EvergreenOfferRedemption = {
	couponId: string
	/** AI_Coupon.fields.evergreenOffer.issue.contactId */
	contactId: string
}

/** Carried on the offer contact's purchase.recorded as domainPayload. */
export type PurchaseRecordedEvergreenOfferPayload = {
	couponId: string
	sameOffer: true
}

export type ContactUnsubscribedSource = {
	email: string
	kitSubscriberId?: string | null
	preferenceKey: string
	/** Where the unsubscribe signal reached ai-hero (preferences-page, unsubscribe-link, ...). */
	source: string
	/** ISO timestamp: the action time forward, the stored optOutAt on backfill. */
	occurredAt: string
}

/**
 * An included-product grant or its end (included-product-entitlement-events),
 * on the user who holds or held it. No amount: ownership only.
 */
export type EntitlementRecordedSource = {
	change: 'granted' | 'revoked'
	/** The grant id drovr folds; stable for one grant and its revoke. */
	entitlementId: string
	userId: string
	email?: string | null
	name?: string | null
	productId: string
	viaProductId: string
	bundlePolicy: string
	occurredAt: string
}

/** The wire payloads drovr's ownership package decodes. */
export type EntitlementGrantedPayload = {
	entitlementId: string
	productId: string
	viaProductId?: string
	bundlePolicy?: string
}
export type EntitlementRevokedPayload = { entitlementId: string }

export const ENTITLEMENT_EVENT_TYPES = [
	'entitlement.granted',
	'entitlement.revoked',
] as const

export type LifecycleContactEventSourceKind =
	| 'purchase-recorded'
	| 'contact-unsubscribed'
	| 'cohort-updates-stopped'
	| 'entitlement-recorded'

export type LifecycleContactEventDecision =
	| {
			status: 'eligible'
			source: LifecycleContactEventSourceKind
			sourceId: string
			contactId: string
			providerIdentityId?: string
			wouldCreateProviderIdentity: boolean
			identityResolutionPath: string
			wouldCreate: NormalizedContactEvent
	  }
	| {
			status: 'skipped'
			source: LifecycleContactEventSourceKind
			sourceId: string
			reason:
				| 'no-existing-contact'
				| 'no-identity-evidence'
				| 'dangling-provider-identity'
				| 'duplicate-semantic-key'
			detail: string
			existing?: ContactEventRecord
	  }

export type LifecycleContactEventSummary = {
	mode: 'preview' | 'write'
	counts: {
		rows: number
		eligible: number
		written: number
		skipped: number
		skippedByReason: Record<string, number>
		createdProviderIdentities: number
	}
	decisions: LifecycleContactEventDecision[]
	written: ContactEventRecord[]
}

const normalizeEmail = (email?: string | null) => {
	const normalized = email?.trim().toLowerCase()
	return normalized && normalized.includes('@') ? normalized : undefined
}

export function purchaseRecordedSemanticKey(purchaseId: string) {
	return `ai-hero:purchase.recorded:purchase:${purchaseId}`.toLowerCase()
}

/**
 * The second record of an evergreen coupon purchase, on the contact behind
 * the buyer's user when that is not the offer contact. That contact may be
 * mid-pitch on its own journey, and must hear about the purchase too.
 */
export function purchaseRecordedBuyerSemanticKey(purchaseId: string) {
	return `${purchaseRecordedSemanticKey(purchaseId)}:buyer`
}

/**
 * The record of a purchase on its current owner's contact after the purchase
 * changed hands. One per (purchase, owner), so a second run for the same owner
 * writes nothing and a later move to a third owner gets its own record. The
 * checkout-time record is never retracted: ContactEvents are append-only, and
 * the person who paid did buy.
 */
export function purchaseRecordedOwnerSemanticKey(
	purchaseId: string,
	ownerUserId: string,
) {
	return `${purchaseRecordedSemanticKey(purchaseId)}:owner:${ownerUserId}`.toLowerCase()
}

export function entitlementRecordedSemanticKey(
	change: EntitlementRecordedSource['change'],
	entitlementId: string,
) {
	return `ai-hero:entitlement.${change}:${entitlementId}`
}

export function entitlementPayloadOf(
	source: EntitlementRecordedSource,
): EntitlementGrantedPayload | EntitlementRevokedPayload {
	return source.change === 'granted'
		? {
				entitlementId: source.entitlementId,
				productId: source.productId,
				viaProductId: source.viaProductId,
				bundlePolicy: source.bundlePolicy,
			}
		: { entitlementId: source.entitlementId }
}

/**
 * One opt-out per address and preference. `repeat` sets a later one apart: see
 * previewContactUnsubscribedDecision.
 */
export function contactUnsubscribedSemanticKey(
	email: string,
	preferenceKey: string,
	repeat = '',
) {
	return `kit:contact.unsubscribed:${email.trim().toLowerCase()}:${preferenceKey}${repeat}`.toLowerCase()
}

/**
 * Payload summaries deliberately avoid signal-taxonomy keywords (purchase,
 * buy, refund, newsletter, course, ...) as bare tokens. Hyphenated keywords do
 * not match single-token taxonomy entries, so a later classification pass
 * cannot misread these operational records as buying/support intent.
 */
export function buildPurchaseRecordedEvent(
	source: PurchaseRecordedSource,
	evidence: ContactIdentityEvidence,
	options: {
		/** Set only on the offer contact's record, never on the buyer copy. */
		evergreenOffer?: PurchaseRecordedEvergreenOfferPayload
		buyerCopy?: boolean
		/** The record for the owner a purchase moved to; wins over buyerCopy. */
		ownerUserId?: string
	} = {},
): NormalizedContactEvent {
	const suffix = options.ownerUserId
		? `:owner:${options.ownerUserId}`
		: options.buyerCopy
			? ':buyer'
			: ''
	const domainPayload = {
		...(source.suppressNewsletterBirth ? { suppressNewsletterBirth: true } : {}),
		...(source.deadlineTimeZone
			? { deadlineTimeZone: source.deadlineTimeZone }
			: {}),
		...(options.evergreenOffer ? { evergreenOffer: options.evergreenOffer } : {}),
		// The owner a purchase moved to never signed up: no newsletter birth.
		...(options.ownerUserId ? { via: 'transfer' as const } : {}),
	}
	return {
		provider: 'ai-hero',
		providerEventId: `purchase:${source.purchaseId}${suffix}`,
		providerReference: `ai-hero:purchase:${source.purchaseId}`,
		eventType: 'purchase.recorded',
		occurredAt: source.purchasedAt,
		semanticIdempotencyKey: options.ownerUserId
			? purchaseRecordedOwnerSemanticKey(source.purchaseId, options.ownerUserId)
			: options.buyerCopy
				? purchaseRecordedBuyerSemanticKey(source.purchaseId)
				: purchaseRecordedSemanticKey(source.purchaseId),
		privacyLevel: 'internal',
		identityEvidence: evidence,
		payloadSummary: {
			summary: `Order recorded for product ${source.productId} with status ${source.status}.`,
			keywords: [
				'purchase-recorded',
				source.productId,
				`status-${source.status.toLowerCase()}`,
			],
			restrictedPayloadStored: false,
		},
		...(Object.keys(domainPayload).length > 0 ? { domainPayload } : {}),
		schemaVersion: CONTACT_EVENT_SCHEMA_VERSION,
	}
}

/** The drovr payload rides in domainPayload.entitlement. */
export function buildEntitlementRecordedEvent(
	source: EntitlementRecordedSource,
	evidence: ContactIdentityEvidence,
): NormalizedContactEvent {
	return {
		provider: 'ai-hero',
		providerEventId: `entitlement:${source.entitlementId}:${source.change}`,
		providerReference: `ai-hero:entitlement:${source.entitlementId}`,
		eventType: `entitlement.${source.change}`,
		occurredAt: source.occurredAt,
		semanticIdempotencyKey: entitlementRecordedSemanticKey(
			source.change,
			source.entitlementId,
		),
		privacyLevel: 'internal',
		identityEvidence: evidence,
		payloadSummary: {
			summary: `Included-entitlement ${source.change}: ${source.productId} via ${source.viaProductId}.`,
			keywords: [
				`entitlement-${source.change}`,
				source.productId,
				`via-${source.viaProductId}`,
			],
			restrictedPayloadStored: false,
		},
		domainPayload: { entitlement: entitlementPayloadOf(source) },
		schemaVersion: CONTACT_EVENT_SCHEMA_VERSION,
	}
}

export function buildContactUnsubscribedEvent(
	source: ContactUnsubscribedSource,
	evidence: ContactIdentityEvidence,
	repeat?: string,
): NormalizedContactEvent {
	const email = source.email.trim().toLowerCase()
	return {
		provider: 'kit',
		providerEventId: `email-preference-opt-out:${source.preferenceKey}:${email}`,
		providerReference: `kit:email-preference:${source.preferenceKey}`,
		eventType: 'contact.unsubscribed',
		occurredAt: source.occurredAt,
		semanticIdempotencyKey: contactUnsubscribedSemanticKey(
			email,
			source.preferenceKey,
			repeat,
		),
		privacyLevel: 'internal',
		identityEvidence: evidence,
		payloadSummary: {
			summary: `Email preference opt-out recorded for preference-${source.preferenceKey}.`,
			keywords: [
				'contact-unsubscribed',
				`preference-${source.preferenceKey}`,
				`source-${source.source}`,
			],
			restrictedPayloadStored: false,
		},
		schemaVersion: CONTACT_EVENT_SCHEMA_VERSION,
	}
}

export type CohortUpdatesStoppedSource = {
	email: string
	kitSubscriberId?: string | null
	/** ISO timestamp of the press. */
	occurredAt: string
}

/**
 * Somebody left cohort updates and nothing else. It is not a
 * contact.unsubscribed, which stops all marketing mail, and no stop rule reads
 * it: drovr hears of it through the Kit tag. One per address.
 */
export function buildCohortUpdatesStoppedEvent(
	source: CohortUpdatesStoppedSource,
	evidence: ContactIdentityEvidence,
): NormalizedContactEvent {
	const email = source.email.trim().toLowerCase()
	return {
		provider: 'kit',
		providerEventId: `cohort-updates-stopped:${email}`,
		providerReference: `kit:tag:${COHORT_UPDATES_STOPPED_KIT_TAG_ID}`,
		eventType: 'contact.cohort-updates-stopped',
		occurredAt: source.occurredAt,
		semanticIdempotencyKey: `kit:contact.cohort-updates-stopped:${email}`,
		privacyLevel: 'internal',
		identityEvidence: evidence,
		payloadSummary: {
			summary: 'Opt-out from cohort-updates recorded.',
			keywords: [
				'cohort-updates-stopped',
				`scope-${LAST_COHORT_MAIL_SCOPE}`,
				'source-unsubscribe-link',
			],
			restrictedPayloadStored: false,
		},
		schemaVersion: CONTACT_EVENT_SCHEMA_VERSION,
	}
}

type LifecycleIdentityInput = {
	userId?: string | null
	kitSubscriberId?: string | null
	email?: string | null
	name?: string | null
}

type LifecycleIdentityResolution =
	| {
			status: 'resolved'
			contact: ContactRecord
			providerIdentity?: ProviderIdentityRecord
			pendingProviderIdentity?: { provider: 'ai-hero'; externalId: string }
			evidence: ContactIdentityEvidence
			path: string
	  }
	| {
			status: 'skipped'
			reason:
				| 'no-existing-contact'
				| 'no-identity-evidence'
				| 'dangling-provider-identity'
			detail: string
	  }

/**
 * Attaches lifecycle events to EXISTING contacts only. An unsubscribe or
 * purchase for an email the marketing log has never seen carries no replay
 * risk (there is no history to over-plan), so unresolved rows are skipped
 * instead of creating provisional contacts.
 */
async function resolveLifecycleIdentity(
	repository: ContactEventPreviewRepository,
	input: LifecycleIdentityInput,
): Promise<LifecycleIdentityResolution> {
	const email = normalizeEmail(input.email)
	if (!input.userId && !input.kitSubscriberId && !email) {
		return {
			status: 'skipped',
			reason: 'no-identity-evidence',
			detail: 'Source row carries no userId, kitSubscriberId, or email.',
		}
	}

	const evidenceFor = (
		contact: ContactRecord,
		providerIdentity: { provider: 'ai-hero' | 'kit'; externalId: string },
	): ContactIdentityEvidence => ({
		email: contact.email ?? email,
		name: contact.name ?? input.name ?? undefined,
		userId: contact.userId ?? input.userId ?? undefined,
		providerIdentity,
		source: providerIdentity.provider,
		strength: 'strong',
	})

	if (input.userId) {
		const identity = await repository.findProviderIdentity(
			'ai-hero',
			input.userId,
		)
		const contact = identity
			? await repository.findContactById(identity.contactId)
			: undefined
		if (identity && !contact) {
			return {
				status: 'skipped',
				reason: 'dangling-provider-identity',
				detail: 'AI Hero provider identity points at a missing Contact; do not create or relink it.',
			}
		}
		if (identity && contact) {
			return {
				status: 'resolved',
				contact,
				providerIdentity: identity,
				evidence: evidenceFor(contact, {
					provider: 'ai-hero',
					externalId: input.userId,
				}),
				path: 'user-id-existing-ai-hero-provider-identity',
			}
		}
	}

	if (input.kitSubscriberId) {
		const identity = await repository.findProviderIdentity(
			'kit',
			input.kitSubscriberId,
		)
		const contact = identity
			? await repository.findContactById(identity.contactId)
			: undefined
		if (identity && contact) {
			return {
				status: 'resolved',
				contact,
				providerIdentity: identity,
				evidence: evidenceFor(contact, {
					provider: 'kit',
					externalId: input.kitSubscriberId,
				}),
				path: 'kit-subscriber-existing-provider-identity',
			}
		}
	}

	const contact =
		(input.userId
			? await repository.findContactByUserId(input.userId)
			: undefined) ?? (email ? await repository.findContactByEmail(email) : undefined)
	if (!contact) {
		return {
			status: 'skipped',
			reason: 'no-existing-contact',
			detail: 'No existing Contact matches the source row identity evidence.',
		}
	}

	return linkExistingContact(repository, {
		contact,
		firstKey: input.userId ?? contact.userId ?? contact.id,
		path: input.userId
			? 'contact-by-user-id-link-ai-hero-identity'
			: 'contact-by-email-link-ai-hero-identity',
		evidenceFor,
	})
}

/**
 * The contact exists but lacks a trusted identity row for this evidence.
 * Follow the linkAiHeroUserIdentities convention: key the ai-hero identity
 * by userId when known so later userId lookups resolve, else by contact id.
 * (provider, externalId) is unique, so an externalId already claimed by a
 * different contact falls back to the contact-id key instead of colliding.
 */
async function linkExistingContact(
	repository: ContactEventPreviewRepository,
	args: {
		contact: ContactRecord
		firstKey: string
		path: string
		evidenceFor: (
			contact: ContactRecord,
			providerIdentity: { provider: 'ai-hero'; externalId: string },
		) => ContactIdentityEvidence
	},
): Promise<LifecycleIdentityResolution> {
	const { contact, path, evidenceFor } = args
	for (const externalId of Array.from(new Set([args.firstKey, contact.id]))) {
		const existingAiHeroIdentity = await repository.findProviderIdentity(
			'ai-hero',
			externalId,
		)
		if (!existingAiHeroIdentity) {
			return {
				status: 'resolved',
				contact,
				pendingProviderIdentity: { provider: 'ai-hero', externalId },
				evidence: evidenceFor(contact, { provider: 'ai-hero', externalId }),
				path,
			}
		}
		if (existingAiHeroIdentity.contactId === contact.id) {
			return {
				status: 'resolved',
				contact,
				providerIdentity: existingAiHeroIdentity,
				evidence: evidenceFor(contact, { provider: 'ai-hero', externalId }),
				path,
			}
		}
	}
	return {
		status: 'skipped',
		reason: 'no-existing-contact',
		detail: `Contact ${contact.id} exists but every candidate ai-hero identity key is claimed by another contact.`,
	}
}

/**
 * The contact an evergreen coupon was issued to. Only that contact's own
 * keys are candidates: the buyer's userId may belong to another contact, and
 * linking it here would merge two people on a coupon's say-so.
 */
async function resolveEvergreenOfferContact(
	repository: ContactEventPreviewRepository,
	contactId: string,
): Promise<LifecycleIdentityResolution> {
	const contact = await repository.findContactById(contactId)
	if (!contact) {
		return {
			status: 'skipped',
			reason: 'no-existing-contact',
			detail: `Evergreen coupon contact ${contactId} does not exist.`,
		}
	}
	return linkExistingContact(repository, {
		contact,
		firstKey: contact.userId ?? contact.id,
		path: 'evergreen-coupon-issue-contact',
		evidenceFor: (resolved, providerIdentity) => ({
			email: resolved.email ?? undefined,
			name: resolved.name ?? undefined,
			userId: resolved.userId ?? undefined,
			providerIdentity,
			source: providerIdentity.provider,
			strength: 'strong',
		}),
	})
}

async function decideLifecycleContactEvent(args: {
	repository: ContactEventPreviewRepository
	source: LifecycleContactEventSourceKind
	sourceId: string
	resolved: LifecycleIdentityResolution
	build: (
		evidence: ContactIdentityEvidence,
		contactId: string,
	) => NormalizedContactEvent | Promise<NormalizedContactEvent>
}): Promise<LifecycleContactEventDecision> {
	const { resolved } = args
	if (resolved.status === 'skipped') {
		return {
			status: 'skipped',
			source: args.source,
			sourceId: args.sourceId,
			reason: resolved.reason,
			detail: resolved.detail,
		}
	}
	const event = await args.build(resolved.evidence, resolved.contact.id)
	const existing = await args.repository.findContactEventBySemanticKey(
		event.semanticIdempotencyKey,
	)
	if (existing) {
		return {
			status: 'skipped',
			source: args.source,
			sourceId: args.sourceId,
			reason: 'duplicate-semantic-key',
			detail: `Contact Event already exists for ${event.semanticIdempotencyKey}`,
			...(existing.contactId === resolved.contact.id
				? {
						existing: {
							...existing,
							...(event.domainPayload === undefined
								? {}
								: { domainPayload: event.domainPayload }),
						},
					}
				: {}),
		}
	}
	return {
		status: 'eligible',
		source: args.source,
		sourceId: args.sourceId,
		contactId: resolved.contact.id,
		providerIdentityId: resolved.providerIdentity?.id,
		wouldCreateProviderIdentity: Boolean(resolved.pendingProviderIdentity),
		identityResolutionPath: resolved.path,
		wouldCreate: event,
	}
}

async function findContactDeadlineTimeZone(
	repository: ContactEventPreviewRepository,
	contactId: string,
): Promise<DeadlineTimeZoneEvidence | undefined> {
	if (!repository.findContactEventsByType) return undefined
	const entryEvents = await repository.findContactEventsByType(
		contactId,
		'value-path.entered',
	)
	const candidates = entryEvents
		.map((event) => {
			const nested = readCoursePayload(event.domainPayload)?.payload
			const deadlineTimeZone =
				restoreEmailCourseEntryPayload(nested)?.deadlineTimeZone ??
				restoreEmailCourseEntryPayload(event.domainPayload)?.deadlineTimeZone
			return deadlineTimeZone
				? { occurredAt: event.occurredAt, deadlineTimeZone }
				: undefined
		})
		.filter(
			(value): value is {
				occurredAt: string
				deadlineTimeZone: DeadlineTimeZoneEvidence
			} => value !== undefined,
		)
		.sort(
			(left, right) =>
				Date.parse(right.occurredAt) - Date.parse(left.occurredAt),
		)
	return candidates[0]?.deadlineTimeZone
}

/**
 * A purchase is recorded on the contact that bought. An evergreen coupon
 * purchase is recorded on the contact the coupon was issued to, whatever
 * user checked out: that contact's offer is the one still pitching (row 194:
 * five coupon buyers got "ends tonight" after they had bought). When the
 * buyer's user resolves to another contact, that contact gets its own
 * record too, so a pitch there stops as it did before.
 */
async function previewPurchaseRecordedDecisions(
	repository: ContactEventPreviewRepository,
	row: PurchaseRecordedSource,
): Promise<LifecycleContactEventDecision[]> {
	const build =
		(options: Parameters<typeof buildPurchaseRecordedEvent>[2]) =>
		async (evidence: ContactIdentityEvidence, contactId: string) => {
			const deadlineTimeZone =
				row.deadlineTimeZone ??
				(await findContactDeadlineTimeZone(repository, contactId))
			return buildPurchaseRecordedEvent(
				deadlineTimeZone ? { ...row, deadlineTimeZone } : row,
				evidence,
				options,
			)
		}
	const buyer = await resolveLifecycleIdentity(repository, {
		userId: row.userId,
		email: row.email,
		name: row.name,
	})
	const offer = row.evergreenOffer
		? await resolveEvergreenOfferContact(
				repository,
				row.evergreenOffer.contactId,
			)
		: undefined
	if (!row.evergreenOffer || !offer || offer.status !== 'resolved') {
		return [
			await decideLifecycleContactEvent({
				repository,
				source: 'purchase-recorded',
				sourceId: row.purchaseId,
				resolved: buyer,
				build: build({}),
			}),
		]
	}
	const decisions = [
		await decideLifecycleContactEvent({
			repository,
			source: 'purchase-recorded',
			sourceId: row.purchaseId,
			resolved: offer,
			build: build({
				evergreenOffer: {
					couponId: row.evergreenOffer.couponId,
					sameOffer: true,
				},
			}),
		}),
	]
	if (buyer.status === 'resolved' && buyer.contact.id !== offer.contact.id) {
		// Before row 194 the unsuffixed record went on the buyer's contact. A
		// replay of such a purchase finds it there: that contact already heard,
		// and a :buyer copy would record the one purchase twice on it.
		const prior = await repository.findContactEventBySemanticKey(
			purchaseRecordedSemanticKey(row.purchaseId),
		)
		if (prior && prior.contactId === buyer.contact.id) {
			decisions.push({
				status: 'skipped',
				source: 'purchase-recorded',
				sourceId: `${row.purchaseId}:buyer`,
				reason: 'duplicate-semantic-key',
				detail: `The pre-fix record for ${row.purchaseId} is already on the buyer's contact.`,
			})
			return decisions
		}
		decisions.push(
			await decideLifecycleContactEvent({
				repository,
				source: 'purchase-recorded',
				sourceId: `${row.purchaseId}:buyer`,
				resolved: buyer,
				build: build({ buyerCopy: true }),
			}),
		)
	}
	return decisions
}

/**
 * The ONE order for finding a purchase owner's contact on the re-home path,
 * mirrored by the reconciler's SQL (purchase-owner-misses.ts):
 *   1. the contact with the owner's user id;
 *   2. else the contact with the owner's email, only if its userId is NULL
 *      (or the owner's): a contact owned by a DIFFERENT user is never taken;
 *   3. else none: the caller ensures a new contact for the owner.
 * There is deliberately NO provider-identity step: the reconciler's SQL does
 * not model one, so a fact on a contact reachable only that way must read as
 * "not recorded" to both. The checkout writer's provider-identity-first,
 * unguarded order is not used here.
 */
async function resolveOwnerRehomeIdentity(
	repository: ContactEventPreviewRepository,
	input: { userId: string; email?: string | null; name?: string | null },
): Promise<LifecycleIdentityResolution> {
	const email = normalizeEmail(input.email)
	const evidenceFor = (
		contact: ContactRecord,
		providerIdentity: { provider: 'ai-hero' | 'kit'; externalId: string },
	): ContactIdentityEvidence => ({
		email: contact.email ?? email,
		name: contact.name ?? input.name ?? undefined,
		userId: contact.userId ?? input.userId,
		providerIdentity,
		source: providerIdentity.provider,
		strength: 'strong',
	})
	const ownedByOwnerOrNobody = (contact: ContactRecord) =>
		!contact.userId || contact.userId === input.userId
	let contact = await repository.findContactByUserId(input.userId)
	if (!contact && email) {
		const byEmail = await repository.findContactByEmail(email)
		if (byEmail && ownedByOwnerOrNobody(byEmail)) contact = byEmail
	}
	if (!contact) {
		return {
			status: 'skipped',
			reason: 'no-existing-contact',
			detail: 'No contact for this owner by user id or an email no other user owns.',
		}
	}
	return linkExistingContact(repository, {
		contact,
		firstKey: input.userId,
		path: 'owner-rehome-contact',
		evidenceFor,
	})
}

/** Like ensureBuyerContact, but with the re-home resolution order above. */
export async function ensureOwnerContact(args: {
	repository: ContactEventWriteRepository &
		Pick<CaptureMarketingRepository, 'createContactAndProviderIdentity'>
	owner: { userId: string; email?: string | null; name?: string | null }
	now?: string
	warn?: (event: string, fields: Record<string, unknown>) => unknown
}) {
	const resolved = await resolveOwnerRehomeIdentity(args.repository, args.owner)
	if (resolved.status === 'resolved') return resolved.contact
	if (resolved.status === 'skipped' && resolved.reason !== 'no-existing-contact') {
		await args.warn?.('owner_contact.identity_conflict_skipped', {
			reason: resolved.reason,
		})
		return undefined
	}
	const email = normalizeEmail(args.owner.email)
	const now = args.now ?? new Date().toISOString()
	const externalId = args.owner.userId
	// (ai-hero, userId) is unique. When it already points at a contact the
	// resolver refused (another user's, or one with no userId or email we
	// share), create the owner's contact WITHOUT an identity: the writer then
	// links it by its own id (linkExistingContact's fallback key).
	if (await args.repository.findProviderIdentity('ai-hero', externalId)) {
		try {
			return await args.repository.createContact({
				userId: args.owner.userId,
				email: email ?? null,
				name: args.owner.name ?? null,
				lifecycle: 'new',
				isProvisional: true,
				createdAt: now,
				updatedAt: now,
			})
		} catch (cause) {
			// A concurrent ensure may have created it: re-read, never create twice.
			const again = await resolveOwnerRehomeIdentity(args.repository, args.owner)
			if (again.status === 'resolved') return again.contact
			throw cause
		}
	}
	const evidence: ContactIdentityEvidence = {
		userId: args.owner.userId,
		email,
		name: args.owner.name ?? undefined,
		providerIdentity: { provider: 'ai-hero', externalId },
		source: 'ai-hero',
		strength: 'strong',
	}
	const result = await args.repository.createContactAndProviderIdentity(
		{
			userId: args.owner.userId,
			email: email ?? null,
			name: args.owner.name ?? null,
			lifecycle: 'new',
			isProvisional: true,
			createdAt: now,
			updatedAt: now,
		},
		{ provider: 'ai-hero', externalId, evidence, createdAt: now, updatedAt: now },
	)
	return result.contact
}

/**
 * "Already recorded" for an owner, the one test the reconciler's SQL also
 * applies (purchase-owner-misses.ts): the owner-keyed event exists on ANY
 * contact, or the checkout record (or its buyer copy) sits on a contact whose
 * userId is the owner, or (no userId contact) sits on the owner's email-only
 * contact. Which contact the writer would pick is not part of it.
 */
export async function purchaseOwnerFactCovered(
	repository: ContactEventPreviewRepository,
	purchaseId: string,
	ownerUserId: string,
	ownerEmail?: string | null,
): Promise<boolean> {
	if (
		await repository.findContactEventBySemanticKey(
			purchaseRecordedOwnerSemanticKey(purchaseId, ownerUserId),
		)
	) {
		return true
	}
	for (const key of [
		purchaseRecordedSemanticKey(purchaseId),
		purchaseRecordedBuyerSemanticKey(purchaseId),
	]) {
		const prior = await repository.findContactEventBySemanticKey(key)
		if (!prior) continue
		const holder = await repository.findContactById(prior.contactId)
		if (holder?.userId === ownerUserId) return true
		// (c) With no userId contact, the owner's email-only contact is where
		// the writer would write; a checkout fact there counts.
		const email = normalizeEmail(ownerEmail)
		if (
			email &&
			holder &&
			!holder.userId &&
			normalizeEmail(holder.email) === email &&
			!(await repository.findContactByUserId(ownerUserId))
		) {
			return true
		}
	}
	return false
}

/**
 * A purchase that changed owner is recorded on the new owner's contact. The
 * contact may already hold the purchase (the owner is the checkout contact, or
 * an earlier record of either kind landed there), in which case nothing is
 * written. The owner is `row.userId`, the purchase's current owner.
 */
async function previewPurchaseOwnerRehomeDecisions(
	repository: ContactEventPreviewRepository,
	row: PurchaseRecordedSource,
): Promise<LifecycleContactEventDecision[]> {
	const ownerUserId = row.userId
	if (!ownerUserId) {
		return [
			{
				status: 'skipped',
				source: 'purchase-recorded',
				sourceId: `${row.purchaseId}:owner`,
				reason: 'no-identity-evidence',
				detail: `Purchase ${row.purchaseId} has no owner to record it on.`,
			},
		]
	}
	if (await purchaseOwnerFactCovered(repository, row.purchaseId, ownerUserId, row.email)) {
		return [
			{
				status: 'skipped',
				source: 'purchase-recorded',
				sourceId: `${row.purchaseId}:owner`,
				reason: 'duplicate-semantic-key',
				detail: `The owner already has a record for ${row.purchaseId}.`,
			},
		]
	}
	const resolved = await resolveOwnerRehomeIdentity(repository, {
		userId: ownerUserId,
		email: row.email,
		name: row.name,
	})
	return [
		await decideLifecycleContactEvent({
			repository,
			source: 'purchase-recorded',
			sourceId: `${row.purchaseId}:owner`,
			resolved,
			build: async (evidence, contactId) => {
				const deadlineTimeZone =
					row.deadlineTimeZone ??
					(await findContactDeadlineTimeZone(repository, contactId))
				return buildPurchaseRecordedEvent(
					deadlineTimeZone ? { ...row, deadlineTimeZone } : row,
					evidence,
					{ ownerUserId },
				)
			},
		}),
	]
}

/** How long an opt-out stands for the same one coming in again. */
const SAME_OPT_OUT_MS = 60 * 1000

/**
 * An opt-out is recorded once however often it is pressed or delivered, and
 * again after each new sign-up. drovr tells us about a sign-up some minutes
 * after it, so an opt-out over a minute after the recorded one counts as new
 * too, at most once a minute. One that changes nothing is harmless there.
 */
async function previewContactUnsubscribedDecision(
	repository: ContactEventPreviewRepository,
	row: ContactUnsubscribedSource,
) {
	return decideLifecycleContactEvent({
		repository,
		source: 'contact-unsubscribed',
		sourceId: `${row.email.trim().toLowerCase()}:${row.preferenceKey}`,
		resolved: await resolveLifecycleIdentity(repository, {
			kitSubscriberId: row.kitSubscriberId,
			email: row.email,
		}),
		build: async (evidence, contactId) => {
			const signUp = await lastResubscribeBefore(
				repository,
				contactId,
				row.occurredAt,
			)
			const after = signUp ? `:after:${signUp}` : ''
			const event = buildContactUnsubscribedEvent(row, evidence, after)
			const recorded = await repository.findContactEventBySemanticKey(
				event.semanticIdempotencyKey,
			)
			const at = Date.parse(row.occurredAt)
			return recorded && at - Date.parse(recorded.occurredAt) > SAME_OPT_OUT_MS
				? buildContactUnsubscribedEvent(
						row,
						evidence,
						`${after}:at:${new Date(at).toISOString().slice(0, 16)}`,
					)
				: event
		},
	})
}

/**
 * The contact's last sign-up at or before an opt-out, in the whole seconds
 * AI_ContactEvent stores. The same second counts, because a stop wins a tie.
 */
async function lastResubscribeBefore(
	repository: ContactEventPreviewRepository,
	contactId: string,
	occurredAt: string,
) {
	const second = (at: string) => Math.round(Date.parse(at) / 1000)
	const events =
		(await repository.findContactEventsByType?.(
			contactId,
			CONTACT_RESUBSCRIBED_EVENT_TYPE,
		)) ?? []
	const until = second(occurredAt)
	const times = events
		.map((event) => second(event.occurredAt))
		.filter((at) => at <= until)
	return times.length
		? new Date(Math.max(...times) * 1000).toISOString()
		: undefined
}

function summarize(
	mode: 'preview' | 'write',
	decisions: LifecycleContactEventDecision[],
	written: ContactEventRecord[],
	createdProviderIdentities: number,
): LifecycleContactEventSummary {
	const skipped = decisions.filter(
		(decision) => decision.status === 'skipped',
	) as Extract<LifecycleContactEventDecision, { status: 'skipped' }>[]
	const skippedByReason: Record<string, number> = {}
	for (const decision of skipped) {
		skippedByReason[decision.reason] =
			(skippedByReason[decision.reason] ?? 0) + 1
	}
	return {
		mode,
		counts: {
			rows: decisions.length,
			eligible: decisions.filter((decision) => decision.status === 'eligible')
				.length,
			written: written.length,
			skipped: skipped.length,
			skippedByReason,
			createdProviderIdentities,
		},
		decisions,
		written,
	}
}

async function writeLifecycleDecisions(args: {
	repository: ContactEventWriteRepository
	decisions: LifecycleContactEventDecision[]
	now: string
}) {
	const written: ContactEventRecord[] = []
	let createdProviderIdentities = 0
	for (const decision of args.decisions) {
		if (decision.status !== 'eligible') continue
		let providerIdentityId = decision.providerIdentityId
		if (!providerIdentityId) {
			const providerIdentityEvidence =
				decision.wouldCreate.identityEvidence.providerIdentity
			if (!providerIdentityEvidence) {
				throw new Error(
					`Eligible lifecycle event ${decision.sourceId} is missing provider identity evidence`,
				)
			}
			const { provider, externalId } = providerIdentityEvidence
			try {
				const identity = await args.repository.createProviderIdentity({
					contactId: decision.contactId,
					provider,
					externalId,
					evidence: decision.wouldCreate.identityEvidence,
					createdAt: args.now,
					updatedAt: args.now,
				})
				providerIdentityId = identity.id
				createdProviderIdentities += 1
			} catch (cause) {
				// One change writes an event per preference, each in its own run.
				const other = await args.repository.findProviderIdentity(
					provider,
					externalId,
				)
				if (other?.contactId !== decision.contactId) throw cause
				providerIdentityId = other.id
			}
		}
		written.push(
			await args.repository.createContactEvent({
				...decision.wouldCreate,
				contactId: decision.contactId,
				providerIdentityId,
				createdAt: args.now,
			}),
		)
	}
	return { written, createdProviderIdentities }
}

async function redispatchDuplicatePurchases(
	repository: ContactEventWriteRepository,
	decisions: LifecycleContactEventDecision[],
) {
	if (!repository.redispatchContactEvent) return
	for (const decision of decisions) {
		if (decision.status === 'skipped' && decision.existing) {
			await repository.redispatchContactEvent(decision.existing)
		}
	}
}

/** Birth ownership contacts without creating consent, course entry, or marketing intents.
 * User-backed births use the repository's atomic identity writer. Email-only
 * births link by Contact id in the lifecycle writer, never by email.
 * Preview and historical lifecycle writers remain existing-contact-only.
 */
export async function ensureBuyerContact(args: {
	repository: ContactEventWriteRepository &
		Pick<CaptureMarketingRepository, 'createContactAndProviderIdentity'>
	buyer: LifecycleIdentityInput
	now?: string
	warn?: (event: string, fields: Record<string, unknown>) => unknown
}) {
	const resolved = await resolveLifecycleIdentity(args.repository, args.buyer)
	if (resolved.status === 'resolved') return resolved.contact
	if (resolved.reason === 'no-identity-evidence') return undefined
	if (resolved.reason === 'dangling-provider-identity') {
		await args.warn?.('buyer_contact.dangling_identity_skipped', {
			reason: resolved.reason,
		})
		return undefined
	}
	const email = normalizeEmail(args.buyer.email)
	if (!args.buyer.userId && !email) return undefined
	const now = args.now ?? new Date().toISOString()
	const contactInput: Omit<ContactRecord, 'id'> = {
		userId: args.buyer.userId ?? null,
		email: email ?? null,
		name: args.buyer.name ?? null,
		lifecycle: 'new',
		isProvisional: true,
		createdAt: now,
		updatedAt: now,
	}
	// Without a user id, the lifecycle writer links the new contact by its
	// own id. Never use an address as the AI Hero provider external id.
	if (!args.buyer.userId) return args.repository.createContact(contactInput)
	const externalId = args.buyer.userId
	const evidence: ContactIdentityEvidence = {
		userId: args.buyer.userId ?? undefined,
		email,
		name: args.buyer.name ?? undefined,
		providerIdentity: { provider: 'ai-hero', externalId },
		source: 'ai-hero',
		strength: 'strong',
	}
	const result = await args.repository.createContactAndProviderIdentity(
		contactInput,
		{
			provider: 'ai-hero',
			externalId,
			evidence,
			createdAt: now,
			updatedAt: now,
		},
	)
	return result.contact
}

export async function previewPurchaseRecordedContactEvents(args: {
	repository: ContactEventPreviewRepository
	rows: PurchaseRecordedSource[]
}): Promise<LifecycleContactEventSummary> {
	const decisions: LifecycleContactEventDecision[] = []
	for (const row of args.rows) {
		decisions.push(
			...(await previewPurchaseRecordedDecisions(args.repository, row)),
		)
	}
	return summarize('preview', decisions, [], 0)
}

export async function writePurchaseRecordedContactEvents(args: {
	repository: ContactEventWriteRepository
	rows: PurchaseRecordedSource[]
	now?: string
	redispatchDuplicates?: boolean
}): Promise<LifecycleContactEventSummary> {
	const now = args.now ?? new Date().toISOString()
	const decisions: LifecycleContactEventDecision[] = []
	for (const row of args.rows) {
		decisions.push(
			...(await previewPurchaseRecordedDecisions(args.repository, row)),
		)
	}
	const { written, createdProviderIdentities } = await writeLifecycleDecisions({
		repository: args.repository,
		decisions,
		now,
	})
	if (args.redispatchDuplicates) {
		await redispatchDuplicatePurchases(args.repository, decisions)
	}
	return summarize('write', decisions, written, createdProviderIdentities)
}

/**
 * Record purchases that changed owner on each current owner's existing
 * contact (see purchaseRecordedOwnerSemanticKey). Ensure the contact first
 * with ensureBuyerContact; this writer never creates one.
 */
export async function writePurchaseOwnerRehomeContactEvents(args: {
	repository: ContactEventWriteRepository
	rows: PurchaseRecordedSource[]
	now?: string
}): Promise<LifecycleContactEventSummary> {
	const now = args.now ?? new Date().toISOString()
	const decisions = await previewPurchaseOwnerRehomeContactEvents(args)
	const { written, createdProviderIdentities } = await writeLifecycleDecisions({
		repository: args.repository,
		decisions,
		now,
	})
	return summarize('write', decisions, written, createdProviderIdentities)
}

export async function previewPurchaseOwnerRehomeContactEvents(args: {
	repository: ContactEventPreviewRepository
	rows: PurchaseRecordedSource[]
}): Promise<LifecycleContactEventDecision[]> {
	const decisions: LifecycleContactEventDecision[] = []
	for (const row of args.rows) {
		decisions.push(
			...(await previewPurchaseOwnerRehomeDecisions(args.repository, row)),
		)
	}
	return decisions
}

/**
 * Grants and revokes land on the holder's existing contact only, like a
 * purchase. The semantic key is the dedupe: a retried fulfilment or a
 * backfill rerun finds the event and writes nothing.
 */
export async function writeEntitlementRecordedContactEvents(args: {
	repository: ContactEventWriteRepository
	rows: EntitlementRecordedSource[]
	now?: string
	redispatchDuplicates?: boolean
}): Promise<LifecycleContactEventSummary> {
	const now = args.now ?? new Date().toISOString()
	const decisions: LifecycleContactEventDecision[] = []
	for (const row of args.rows) {
		decisions.push(
			await decideLifecycleContactEvent({
				repository: args.repository,
				source: 'entitlement-recorded',
				sourceId: `${row.entitlementId}:${row.change}`,
				resolved: await resolveLifecycleIdentity(args.repository, {
					userId: row.userId,
					email: row.email,
					name: row.name,
				}),
				build: (evidence) => buildEntitlementRecordedEvent(row, evidence),
			}),
		)
	}
	const { written, createdProviderIdentities } = await writeLifecycleDecisions({
		repository: args.repository,
		decisions,
		now,
	})
	if (args.redispatchDuplicates) {
		await redispatchDuplicatePurchases(args.repository, decisions)
	}
	return summarize('write', decisions, written, createdProviderIdentities)
}

export async function previewContactUnsubscribedContactEvents(args: {
	repository: ContactEventPreviewRepository
	rows: ContactUnsubscribedSource[]
}): Promise<LifecycleContactEventSummary> {
	const decisions: LifecycleContactEventDecision[] = []
	for (const row of args.rows) {
		decisions.push(
			await previewContactUnsubscribedDecision(args.repository, row),
		)
	}
	return summarize('preview', decisions, [], 0)
}

export async function writeContactUnsubscribedContactEvents(args: {
	repository: ContactEventWriteRepository
	rows: ContactUnsubscribedSource[]
	now?: string
}): Promise<LifecycleContactEventSummary> {
	const now = args.now ?? new Date().toISOString()
	const decisions: LifecycleContactEventDecision[] = []
	for (const row of args.rows) {
		decisions.push(
			await previewContactUnsubscribedDecision(args.repository, row),
		)
	}
	const { written, createdProviderIdentities } = await writeLifecycleDecisions({
		repository: args.repository,
		decisions,
		now,
	})
	return summarize('write', decisions, written, createdProviderIdentities)
}

export async function writeCohortUpdatesStoppedContactEvent(args: {
	repository: ContactEventWriteRepository
	row: CohortUpdatesStoppedSource
	now?: string
}): Promise<LifecycleContactEventSummary> {
	const { repository, row } = args
	const decision = await decideLifecycleContactEvent({
		repository,
		source: 'cohort-updates-stopped',
		sourceId: row.email.trim().toLowerCase(),
		resolved: await resolveLifecycleIdentity(repository, {
			kitSubscriberId: row.kitSubscriberId,
			email: row.email,
		}),
		build: (evidence) => buildCohortUpdatesStoppedEvent(row, evidence),
	})
	const { written, createdProviderIdentities } = await writeLifecycleDecisions({
		repository,
		decisions: [decision],
		now: args.now ?? new Date().toISOString(),
	})
	return summarize('write', [decision], written, createdProviderIdentities)
}
