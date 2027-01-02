import type { DrovrContactProfileSyncRequested } from '@/inngest/events/drovr'

import { createHash } from 'node:crypto'

import { isSyntheticPrincipalId } from '@/lib/synthetic-principal'

import {
	CONSENT_IDENTITY_CHANGED_HOLD,
	CONSENT_RECORD_MISSING_HOLD,
	CONSENT_SCHEMA_MISSING_HOLD,
	consentStillBound,
	isConsentSchemaMissing,
	isPurchaseInitEventId,
	PURCHASE_CONSENT_UNPROVED_HOLD,
	toProfileConsent,
	type ConsentSchemaMissing,
	type ContactPurchaseConsent,
	type ProfileConsent,
} from './contact-consent'
import type { ContactProfileVersion } from './contact-profile-version'
import type { ContactEventRecord } from './types'
import {
	birthThenRedeliver,
	contactSyncStarterRequests,
	contactSyncRetryRequest,
} from './contact-sync-straggler-retry'
import { parseDrovrProfileSyncConfig } from './drovr-contact-profile-sync-requests'
import {
	sendContactSyncStarters,
	stragglerOwnershipEnabled,
} from './contact-sync-starter-batches'

import {
	findEvergreenOffer,
	readContactSendStanding,
	type DrovrPersonalizeRepository,
} from './drovr-personalize'
import {
	DROVR_AUTHORITY_TENANT_ID,
	DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
	DROVR_EVERGREEN_OFFER_JOURNEY_ID,
	DROVR_SKILLS_COURSE_JOURNEY_ID,
	type DrovrShadowEvent,
} from './drovr-shadow-emitter'
import type { DeferredDrovrEvent } from './drovr-shadow-delivery'
import { SKILLS_WORKFLOW_EMAIL_STEPS } from './skills-workflow-path'
import type { ValuePathAnswerPageResource } from './value-path-answer-page'
import {
	buildValuePathEmailPersonalization,
	VALUE_PATH_SEND_TIME_FIELDS,
	valuePathEmailLinkWindow,
} from './value-path-email-executor'
import type { ValuePathLinkAnchorStore } from './value-path-link-anchor'
import { PROFILE_RESTATEMENT_AGE_MS } from './drovr-profile-restatement-sweep'

/**
 * Contact sync (2026-09-26): drovr stops calling ai-hero's personalize
 * endpoint on every PostShiba send and renders from a profile ai-hero pushes
 * to `org-aihero` / `contact-directory`. The endpoint stays as drovr's
 * fallback, so everything here is built from the same functions it uses.
 *
 * Off until drovr's contact-directory release accepts these event types.
 */

export {
	offerProfileSyncRequests,
	parseDrovrProfileSyncConfig,
	requestContactProfileSync,
	requestContactProfileSyncSafely,
	type DrovrProfileSyncConfig,
} from './drovr-contact-profile-sync-requests'

/**
 * Reasons that stop a send without being a suppression. Suppressions
 * (unsubscribed, bounced, complained, suppressed) have drovr's own rows,
 * the send authority (#324); a hold blocks through the profile.
 */
export const CONTACT_PROFILE_HOLDS = [
	'stale-state',
	'identity-conflict',
	'support-intent',
	'team-sales-intent',
	'contact-email-missing',
] as const

export function contactProfileHolds(reasons: readonly string[]): string[] {
	return CONTACT_PROFILE_HOLDS.filter((hold) => reasons.includes(hold))
}

/**
 * The hold a buyer-only identity profile carries instead of `stale-state`
 * when the contact has no ContactState at all. Buyer births create no
 * consent and no marketing state on purpose (ensureBuyerContact), so the
 * profile says that, rather than claiming a stale classification. drovr
 * holds a send on any non-empty holds list, so this still stops every send;
 * omitting the hold would release them.
 */
export const NO_MARKETING_STATE_HOLD = 'no-marketing-state' as const

/**
 * A fact holder outside every sending journey: identity only (no links, no
 * offers), and an absent marketing state named as such.
 */
export function buyerOnlyProfileSnapshot(
	snapshot: ContactProfileSnapshot,
): ContactProfileSnapshot {
	const holds = snapshot.noMarketingState
		? [
				...new Set(
					snapshot.profile.holds.map((hold) =>
						hold === 'stale-state' ? NO_MARKETING_STATE_HOLD : hold,
					),
				),
			]
		: snapshot.profile.holds
	return {
		...snapshot,
		profile: { ...snapshot.profile, holds },
		links: [],
		offers: [],
	}
}

export type ContactProfile = {
	email: string
	firstName: string | null
	holds: string[]
	/**
	 * The recorded consent basis with its provenance. Present only for a
	 * purchase-basis state, so every other profile (and its content hash) is
	 * unchanged.
	 */
	consent?: ProfileConsent
}

export type ContactLinksIssue = {
	journeyId: string
	emailKey: string
	issuedAt: string
	expiresAt: string
	/** Input-derived only; see sendTimeFields. */
	variables: Record<string, string>
	/** Keys drovr fills with the send's dueAt at render. */
	sendTimeFields: string[]
}

export type ContactOfferIssue = {
	journeyId: string
	emailKey?: string
	couponId: string
	variables: Record<string, string>
}

/** Separates the send-time stamps from what the contact's inputs decide. */
export function splitSendTimeFields(fields: Record<string, string>): {
	variables: Record<string, string>
	sendTimeFields: string[]
} {
	const variables: Record<string, string> = {}
	const sendTimeFields: string[] = []
	for (const [key, value] of Object.entries(fields)) {
		if (VALUE_PATH_SEND_TIME_FIELDS.includes(key)) sendTimeFields.push(key)
		else variables[key] = value
	}
	return { variables, sendTimeFields }
}

/**
 * Every email of one value path, issued eagerly: its link window (anchored
 * at the first issue, shared with the live send) and the variables live
 * personalize would answer inside that window. An email whose
 * personalization would be held, or whose anchor store is unavailable, is
 * left out: drovr has no links for it and asks the live endpoint, which
 * answers with the reasons.
 */
export async function buildValuePathJourneyLinks(args: {
	contactId: string
	kitSubscriberId?: string
	valuePathSlug: string
	answerPages: ValuePathAnswerPageResource[]
	baseUrl: string
	pathTokenSecret?: string
	linkAnchors: ValuePathLinkAnchorStore
	now: string
	warn?: (event: string, fields: Record<string, unknown>) => unknown
}): Promise<ContactLinksIssue[]> {
	const links: ContactLinksIssue[] = []
	for (const step of SKILLS_WORKFLOW_EMAIL_STEPS) {
		if (step.valuePathSlug !== args.valuePathSlug) continue
		const inputs = {
			contactId: args.contactId,
			kitSubscriberId: args.kitSubscriberId,
			valuePathSlug: step.valuePathSlug,
			emailResourceId: step.emailResourceId,
			answerPages: args.answerPages,
			baseUrl: args.baseUrl,
			pathTokenSecret: args.pathTokenSecret,
		}
		// Validate before anchoring, as the live send does.
		if (
			!buildValuePathEmailPersonalization({ ...inputs, now: args.now }).passed
		)
			continue
		const window = await valuePathEmailLinkWindow({
			...inputs,
			linkAnchors: args.linkAnchors,
			now: args.now,
			warn: args.warn,
		})
		if (!window) continue
		const personalization = buildValuePathEmailPersonalization({
			...inputs,
			now: args.now,
			linkExpiresAt: window.expiresAt,
		})
		if (!personalization.passed) continue
		links.push({
			journeyId: DROVR_SKILLS_COURSE_JOURNEY_ID,
			emailKey: step.emailResourceId,
			issuedAt: window.issuedAt,
			expiresAt: window.expiresAt,
			...splitSendTimeFields(personalization.fields),
		})
	}
	return links
}

/**
 * One sync's events at one profileVersion: the profile, then the links and
 * offers it carries. drovr keeps the highest version per contact (and, for
 * links, per journey and email), so a replay or an out-of-order delivery
 * converges; each key is replay-safe on its own.
 *
 * Every key carries the version. drovr takes a link or offer only at a
 * higher version, so an unchanged one re-sent at v+1 must be a new event:
 * under a version-free key it was deduped, the directory kept it at v, and
 * drovr's step 2 read the contact as stale for good.
 */
export function buildContactProfileEvents(args: {
	contactId: string
	profileVersion: number
	occurredAt: string
	profile: ContactProfile
	links: readonly ContactLinksIssue[]
	offers: readonly ContactOfferIssue[]
}): DrovrShadowEvent[] {
	const base = {
		tenantId: DROVR_AUTHORITY_TENANT_ID,
		contactId: args.contactId,
		journeyId: DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
		occurredAt: args.occurredAt,
	} as const
	const { profileVersion } = args
	return [
		{
			...base,
			type: 'contact.profile.updated',
			idempotencyKey: `profile:${args.contactId}:${profileVersion}`,
			payload: { profileVersion, ...args.profile },
		},
		...args.links.map(
			(link): DrovrShadowEvent => ({
				...base,
				type: 'contact.links.issued',
				idempotencyKey: `links:${args.contactId}:${link.journeyId}:${link.emailKey}:${link.issuedAt}:v${profileVersion}`,
				payload: { profileVersion, ...link },
			}),
		),
		...args.offers.map(
			({ couponId, ...offer }): DrovrShadowEvent => ({
				...base,
				type: 'contact.offer.issued',
				idempotencyKey: `offer:${args.contactId}:${couponId}:v${profileVersion}`,
				payload: { profileVersion, ...offer },
			}),
		),
	]
}

export type ContactKitIdentity = {
	kitSubscriberId?: string
	identityConflict: boolean
}

/**
 * More than one Kit identity for a contact is ambiguous: never choose a
 * subscriber id arbitrarily when signing an answer link. Shared with the
 * personalize route.
 */
export function kitIdentityOf(
	externalIds: readonly string[],
): ContactKitIdentity {
	if (externalIds.length > 1) return { identityConflict: true }
	const [kitSubscriberId] = externalIds
	return kitSubscriberId
		? { kitSubscriberId, identityConflict: false }
		: { identityConflict: false }
}

export type ContactProfileSnapshot = {
	/**
	 * Set only for an unsubscribed contact: drovr refuses their profile,
	 * links and offers forever, so the sync holds them (stops still flow).
	 */
	unsubscribed?: true
	/** `stale-state` comes only from a missing ContactState (never classified). */
	noMarketingState?: true
	occurredAt: string
	profile: ContactProfile
	links: ContactLinksIssue[]
	offers: ContactOfferIssue[]
}

/**
 * One contact's profile as drovr stores it, read through the same functions
 * live personalize answers from. Links are issued only for a contact that
 * can be sent to (a held or suppressed contact records no first issue, as
 * on the live send) and only for the path asked for.
 */
export async function readContactProfileSnapshot(args: {
	repository: DrovrPersonalizeRepository
	contactId: string
	kitIdentity: ContactKitIdentity
	valuePathSlug?: string
	answerPages: ValuePathAnswerPageResource[]
	baseUrl: string
	pathTokenSecret?: string
	linkAnchors: ValuePathLinkAnchorStore
	now: string
	warn?: (event: string, fields: Record<string, unknown>) => unknown
	/** Read only for a purchase-init state. Unwired, such a state stays held. */
	readPurchaseConsent?: (
		contactId: string,
	) => Promise<ContactPurchaseConsent | undefined | ConsentSchemaMissing>
	/** drovr persists and reads back the purchase basis (reviewed code constant). */
	purchaseConsentReceiverProved?: boolean
}): Promise<ContactProfileSnapshot | undefined> {
	const standing = await readContactSendStanding({
		repository: args.repository,
		contactId: args.contactId,
		identityConflict: args.kitIdentity.identityConflict,
	})
	if (!standing) return undefined
	const holds = contactProfileHolds(standing.reasons)
	let consent: ProfileConsent | undefined
	if (isPurchaseInitEventId(standing.stateEventId)) {
		// Fail closed: the basis is attached only when its row is present,
		// is this state's, and still names the contact's user and address.
		const record = await args.readPurchaseConsent?.(standing.contact.id)
		const failed = isConsentSchemaMissing(record)
			? CONSENT_SCHEMA_MISSING_HOLD
			: !record || record.stateEventId !== standing.stateEventId
				? CONSENT_RECORD_MISSING_HOLD
				: !consentStillBound(record, standing.contact)
					? CONSENT_IDENTITY_CHANGED_HOLD
					: undefined
		if (failed || !record || isConsentSchemaMissing(record)) {
			holds.push(failed ?? CONSENT_RECORD_MISSING_HOLD)
			args.warn?.('drovr.profile_sync.consent_unusable', {
				contactId: standing.contact.id,
				hold: failed,
			})
		} else {
			consent = toProfileConsent(record)
			if (!args.purchaseConsentReceiverProved)
				holds.push(PURCHASE_CONSENT_UNPROVED_HOLD)
		}
	}
	const links =
		args.valuePathSlug && standing.reasons.length === 0
			? await buildValuePathJourneyLinks({
					contactId: standing.contact.id,
					kitSubscriberId: args.kitIdentity.kitSubscriberId,
					valuePathSlug: args.valuePathSlug,
					answerPages: args.answerPages,
					baseUrl: args.baseUrl,
					pathTokenSecret: args.pathTokenSecret,
					linkAnchors: args.linkAnchors,
					now: args.now,
					warn: args.warn,
				})
			: []
	const offer = await findEvergreenOffer({
		repository: args.repository,
		contactId: standing.contact.id,
		origin: args.baseUrl,
	})
	return {
		...(standing.reasons.includes('unsubscribed')
			? { unsubscribed: true as const }
			: {}),
		...(standing.noMarketingState ? { noMarketingState: true as const } : {}),
		occurredAt: args.now,
		profile: {
			email: standing.email,
			firstName: standing.firstName,
			holds,
			...(consent ? { consent } : {}),
		},
		links,
		offers: offer
			? [{ journeyId: DROVR_EVERGREEN_OFFER_JOURNEY_ID, ...offer }]
			: [],
	}
}

/**
 * What a sync would push, as one digest: the profile, every link window and
 * its variables, and every offer, in a fixed order. When the snapshot was
 * read and the order things came in do not count, so an unchanged contact
 * hashes the same on every run.
 */
export function contactProfileContentHash(
	snapshot: Pick<ContactProfileSnapshot, 'profile' | 'links' | 'offers'>,
): string {
	const byKey = <T>(items: readonly T[], key: (item: T) => string) =>
		[...items].sort((left, right) => key(left).localeCompare(key(right)))
	return createHash('sha256')
		.update(
			canonicalJson({
				profile: snapshot.profile,
				links: byKey(
					snapshot.links,
					(link) => `${link.journeyId}\u0000${link.emailKey}`,
				),
				offers: byKey(snapshot.offers, (offer) => offer.couponId),
			}),
		)
		.digest('hex')
}

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
	if (value && typeof value === 'object') {
		return `{${Object.keys(value)
			.sort()
			.map(
				(key) =>
					`${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
			)
			.join(',')}}`
	}
	return JSON.stringify(value ?? null)
}

/** A purchase remains buyer evidence. An entitlement qualifies only while its
 * own grant is not followed by a revoke (ties favor revoke). Unrelated grants
 * and revokes do not cancel each other.
 */
export function hasUnrevokedBuyerFact(
	events: readonly (Pick<
		ContactEventRecord,
		'eventType' | 'occurredAt' | 'domainPayload'
	> & { semanticIdempotencyKey?: string })[],
): boolean {
	if (events.some((event) => event.eventType === 'purchase.recorded'))
		return true
	const entitlementId = (event: (typeof events)[number]) => {
		// domainPayload is delivery-only, not a ContactEvent SQL column.
		// Lifecycle keys retain the full grant id, including restoration suffixes.
		const prefix = `ai-hero:${event.eventType}:`
		if (event.semanticIdempotencyKey?.startsWith(prefix)) {
			return event.semanticIdempotencyKey.slice(prefix.length) || undefined
		}
		const domain = event.domainPayload
		const payload =
			domain && typeof domain === 'object' && 'entitlement' in domain
				? domain.entitlement
				: undefined
		return payload &&
			typeof payload === 'object' &&
			'entitlementId' in payload &&
			typeof payload.entitlementId === 'string'
			? payload.entitlementId
			: undefined
	}
	return events.some((grant) => {
		if (grant.eventType !== 'entitlement.granted') return false
		const id = entitlementId(grant)
		const at = Date.parse(grant.occurredAt)
		if (!id || !Number.isFinite(at)) return false
		return !events.some(
			(revoke) =>
				revoke.eventType === 'entitlement.revoked' &&
				entitlementId(revoke) === id &&
				Date.parse(revoke.occurredAt) >= at,
		)
	})
}

export type ContactProfileSyncReceipt =
	| { status: 'skipped'; reason: string }
	| {
			status: 'sent'
			profileVersion: number
			links: number
			offers: number
			accepted: number
			rejected: number
	  }
	/**
	 * drovr refused the push as event-not-live (or cold-start-unhandled):
	 * nothing recorded, and the same events are scheduled for after its
	 * straggler pass. It does not hold the heartbeat back (contract §3).
	 */
	| {
			status: 'deferred'
			reason: DeferredDrovrEvent['reason']
			profileVersion: number
			deferred: number
	  }

type SyncStep = {
	run<T>(id: string, callback: () => Promise<T>): Promise<unknown>
	sendEvent(id: string, payload: unknown): Promise<unknown>
}

type DeliveryResult =
	| { accepted: number; rejected: number; deferred?: DeferredDrovrEvent[] }
	| 'not-configured'

/**
 * One contact's profile to drovr's contact directory: read it, version it by
 * content, and post the events, answering `sent` only once drovr took them
 * (the contact-sync reconcile's watermark relies on that). A new content
 * moves the version; acknowledged content skips except for a 60-day
 * profile-only re-statement by reconcile. Events addressed to the authority
 * tenant go straight to it: no owner fan-out. Read before versioning, so a missing
 * contact spends no version; per-contact concurrency of one keeps a higher
 * version carrying newer content. A 5xx, a network failure or drovr's 409
 * event-not-live throws, and the step retries.
 */
export async function runContactProfileSync(args: {
	event: Pick<DrovrContactProfileSyncRequested, 'data'>
	step: SyncStep
	env: Readonly<Record<string, string | undefined>>
	readSnapshot: (request: {
		contactId: string
		valuePathSlug?: string
	}) => Promise<ContactProfileSnapshot | undefined>
	versionFor: (
		contactId: string,
		contentHash: string,
	) => Promise<ContactProfileVersion>
	deliver: (events: DrovrShadowEvent[]) => Promise<DeliveryResult>
	/** The value path drovr owns for the contact, when a request names none. */
	ownedPath: (contactId: string) => Promise<string | undefined>
	/** drovr's scope: an owner assignment for a sending journey. */
	onSendingJourney: (contactId: string) => Promise<boolean>
	/** Ownership facts need an email identity even without a sending journey. */
	hasBuyerFact?: (contactId: string) => Promise<boolean>
	now?: () => number
	/** Births directory actors drovr answered cold-start-unhandled for (§4). */
	birth: (contactIds: string[]) => Promise<void>
	/** Records that drovr fully accepted this version (the version store). */
	acknowledge: (contactId: string, profileVersion: number) => Promise<void>
}): Promise<ContactProfileSyncReceipt> {
	const admission = args.event.data.reason === 'skills-admission'
	const config = parseDrovrProfileSyncConfig(args.env)
	if (!config.enabled) return { status: 'skipped', reason: config.reason }
	const { contactId, valuePathSlug } = args.event.data
	if (isSyntheticPrincipalId(contactId)) {
		return { status: 'skipped', reason: 'synthetic-principal' }
	}
	// Sending journeys keep their existing profile/links/offers. Fact holders
	// outside those journeys get an identity-only profile, never send links.
	const inScope = (await args.step.run('sending-journey', () =>
		args.onSendingJourney(contactId),
	)) as boolean
	// A signed-in request also needs an address before it owns any journey.
	if (!inScope && !admission) {
		const buyer = (await args.step.run('buyer-fact', async () =>
			args.hasBuyerFact ? args.hasBuyerFact(contactId) : false,
		)) as boolean
		if (!buyer) return { status: 'skipped', reason: 'no-sending-journey' }
	}
	const snapshot = (await args.step.run('read-profile', async () => {
		const read = await args.readSnapshot({
			contactId,
			valuePathSlug: inScope
				? (valuePathSlug ?? (await args.ownedPath(contactId)))
				: undefined,
		})
		return read && !inScope ? buyerOnlyProfileSnapshot(read) : read
	})) as ContactProfileSnapshot | undefined
	if (!snapshot) return { status: 'skipped', reason: 'contact-missing' }
	// Held, not pushed: no send, no birth, no retry chain. The stop and
	// suppression events travel on their own path.
	if (snapshot.unsubscribed)
		return { status: 'skipped', reason: 'unsubscribed-held' }
	// drovr ignores a profile without an email as malformed (contract §2);
	// with none, it falls back to live personalize, which holds the contact.
	if (!snapshot.profile.email.trim())
		return { status: 'skipped', reason: 'contact-email-missing' }
	// Content alone sets the version; re-statements never bump it.
	const { profileVersion, since, acknowledged, acknowledgedAt } =
		(await args.step.run('profile-version', () =>
			args.versionFor(contactId, contactProfileContentHash(snapshot)),
		)) as ContactProfileVersion
	// Reconcile owes a 60-day re-statement; sweep discovery can also owe
	// an inactive-link rotation. Both must acknowledge a profile delivery.
	// drovr's 90-day backstop needs a fresh occurredAt for its laterOf fold;
	// a new profile key gets past ingress dedupe. Links/offers need neither.
	let restatedAt: number | undefined
	const weekMs = 7 * 24 * 60 * 60 * 1000
	const sweepDue = args.event.data.reason === 'restatement-due'
	// An ordinary sync can acknowledge an outbox handoff. Admission needs
	// the receiver's answer, even for unchanged content (same event key).
	if (acknowledged && !admission) {
		if (args.event.data.reason !== 'reconcile' && !sweepDue)
			return { status: 'skipped', reason: 'unchanged' }
		const at = (await args.step.run('profile-restatement-at', async () =>
			(args.now ?? Date.now)(),
		)) as number
		if (
			!sweepDue &&
			acknowledgedAt &&
			at - Date.parse(acknowledgedAt) < PROFILE_RESTATEMENT_AGE_MS
		)
			return { status: 'skipped', reason: 'unchanged' }
		restatedAt = at
	}
	const profileOnly = restatedAt !== undefined || admission
	const events = buildContactProfileEvents({
		contactId,
		profileVersion,
		...snapshot,
		...(profileOnly ? { links: [], offers: [] } : {}),
		occurredAt:
			restatedAt !== undefined ? new Date(restatedAt).toISOString() : since,
	})
	if (restatedAt !== undefined) {
		// A rotation can follow an accepted weekly re-state inside that week.
		// Sweep days use a distinct namespace; same-day replays still dedupe.
		// Ordinary reconcile keeps its existing epoch-week keys.
		events[0]!.idempotencyKey += sweepDue
			? `:s${Math.floor(restatedAt / 86400000)}`
			: `:r${Math.floor(restatedAt / weekMs)}`
	}
	const delivered = (await args.step.run('deliver-profile', () =>
		args.deliver(events),
	)) as DeliveryResult
	if (delivered === 'not-configured') {
		return { status: 'skipped', reason: 'drovr-not-configured' }
	}
	const resolved = await birthThenRedeliver({
		deferred: delivered.deferred ?? [],
		step: args.step,
		birth: args.birth,
		deliver: async (events) => {
			const again = await args.deliver(events)
			if (again === 'not-configured')
				throw new Error('drovr stopped being configured mid-sync')
			return again
		},
	})
	const deferred = resolved.deferred
	const accepted = delivered.accepted + resolved.accepted
	const rejected = delivered.rejected + resolved.rejected
	// Admission has its own bounded readback and confirmation fallback.
	// Never let a delayed retry acknowledge a partial profile-only batch.
	if (admission && accepted !== 1)
		return {
			status: 'skipped',
			reason: deferred[0]?.reason ?? 'drovr-rejected',
		}
	if (deferred.length > 0) {
		const at = (await args.step.run('defer-at', async () =>
			(args.now ?? Date.now)(),
		)) as number
		// The retry may vouch for this version only if nothing was rejected.
		if (stragglerOwnershipEnabled(args.env)) {
			await sendContactSyncStarters(
				args.step,
				'defer-refused',
				contactSyncStarterRequests(
					deferred,
					at,
					rejected === 0 ? { contactId, profileVersion } : undefined,
				),
			)
		} else {
			await args.step.sendEvent(
				'defer-refused',
				contactSyncRetryRequest(
					deferred,
					1,
					at,
					rejected === 0 ? { contactId, profileVersion } : undefined,
				),
			)
		}
		return {
			status: 'deferred',
			reason: deferred[0]!.reason,
			profileVersion,
			deferred: deferred.length,
		}
	}
	// A final 4xx (a bad key, a refused event) is logged by the delivery
	// and never retried (contract §4); it never reads as sent.
	if (rejected > 0) {
		return { status: 'skipped', reason: 'drovr-rejected' }
	}
	// Admission only proves the address. Don't acknowledge unsent links or
	// offers, or move the restatement clock for a replayed profile.
	if (
		!admission ||
		(!acknowledged && !snapshot.links.length && !snapshot.offers.length)
	) {
		await args.step.run('acknowledge-version', () =>
			args.acknowledge(contactId, profileVersion),
		)
	}
	return {
		status: 'sent',
		profileVersion,
		links: profileOnly ? 0 : snapshot.links.length,
		offers: profileOnly ? 0 : snapshot.offers.length,
		accepted,
		rejected,
	}
}
