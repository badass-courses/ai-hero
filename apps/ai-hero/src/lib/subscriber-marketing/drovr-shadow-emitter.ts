import { admitValuePathBirths } from './drovr-value-path-birth-admission'
import type { BeforeDrovrBirths } from './contact-ownership-replay'
import { env } from '@/env.mjs'
import { withoutSyntheticContacts } from '@/lib/synthetic-principal'
import { log } from '@/server/logger'

import { parseIanaTimeZone } from './evergreen-offer-journey/primitives'
import { clampBirths, logClampedBirths } from './drovr-birth-clamp'
import { drovrFailureReason } from './drovr-failure'
import { isOutboxBirth, isOutboxStop } from './drovr-outbox'
import { parseRetryAfterMs } from './drovr-retry-after'
import {
	drovrStopVerdict,
	isEventNotLiveProblem,
	isStopEvent,
} from './drovr-stop-verdict'
import type {
	EntitlementGrantedPayload,
	EntitlementRevokedPayload,
} from './lifecycle-contact-events'
import type { ContactEventRecord, SideEffectIntent } from './types'
import { valuePathIntentCompletedAt } from './value-path-completion'
import { SHADOW_NEWSLETTER_JOURNEY_ID } from './drovr-shadow-newsletter'

export const DROVR_SHADOW_TENANT_ID = 'org-aihero-shadow' as const
export const DROVR_SKILLS_COURSE_JOURNEY_ID =
	'value-path-skills-course' as const
export const DROVR_EVERGREEN_OFFER_JOURNEY_ID =
	'crash-course-evergreen-offer' as const
export const DROVR_SHADOW_NEWSLETTER_JOURNEY_ID = SHADOW_NEWSLETTER_JOURNEY_ID
export const DROVR_CONTACT_DIRECTORY_JOURNEY_ID = 'contact-directory' as const
export const DROVR_FALLBACK_TIMEZONE = 'America/Los_Angeles' as const

/** Tenants ai-hero speaks to: the shadow, and the authority once cut over. */
export const DROVR_AUTHORITY_TENANT_ID = 'org-aihero' as const
export type DrovrTenantId =
	| typeof DROVR_SHADOW_TENANT_ID
	| typeof DROVR_AUTHORITY_TENANT_ID
export type DrovrJourneyId =
	| typeof DROVR_SKILLS_COURSE_JOURNEY_ID
	| typeof DROVR_EVERGREEN_OFFER_JOURNEY_ID
	| typeof DROVR_SHADOW_NEWSLETTER_JOURNEY_ID
	| typeof DROVR_CONTACT_DIRECTORY_JOURNEY_ID

export type DrovrPinnedTimezonePayload = {
	timezone: string
	timezoneSource: 'vercel-header' | 'fallback'
}

export type DrovrContactDirectoryBirthPayload = {
	createdAt: string
	kitSubscriberId?: string
	lifecycle: 'provisional'
	source: 'ai-hero'
	sourceLifecycle?: string
}

/** Contact sync (drovr-contact-profile-sync): what drovr renders from. */
export type DrovrContactProfilePayload = {
	profileVersion: number
	email: string
	firstName: string | null
	holds: string[]
}

export type DrovrContactLinksPayload = {
	profileVersion: number
	journeyId: string
	emailKey: string
	issuedAt: string
	expiresAt: string
	variables: Record<string, string>
	/** Keys drovr fills with the send's dueAt at render. */
	sendTimeFields: string[]
}

export type DrovrContactOfferPayload = {
	profileVersion: number
	journeyId: string
	emailKey?: string
	variables: Record<string, string>
}

export type DrovrShadowEvent = {
	tenantId: DrovrTenantId
	contactId: string
	journeyId: DrovrJourneyId
	type:
		| 'contact.created'
		| 'contact.confirmed'
		| 'contact.bounced'
		| 'contact.complained'
		| 'value-path.answer-selected'
		| 'coupon.issued'
		| 'coupon.failed'
		| 'intent.failed'
		| 'shadow.entered'
		| 'list.subscribed'
		| 'list.unsubscribed'
		| 'email.completed'
		| 'course.sequence-exhausted'
		| 'contact.unsubscribed'
		| 'contact.resubscribed'
		| 'purchase.recorded'
		| 'entitlement.granted'
		| 'entitlement.revoked'
		| 'contact.profile.updated'
		| 'contact.links.issued'
		| 'contact.offer.issued'
	occurredAt: string
	idempotencyKey: string
	payload?:
		| {
				emailResourceId: string
				/** The team email a "Team workflows" answer switches to (drovr v13). */
				nextEmailResourceId?: string
				clickIntent?: 'deferred'
				answer?: string
				surveyId?: string
				provider?: typeof KIT_EMAIL_PROVIDER
		  }
		| { messageId: string; provider?: typeof KIT_EMAIL_PROVIDER }
		| { couponId: string; expiresAt: string }
		| { reasonClass: string; reason: string }
		| { list: string }
		| { scope: 'course' | 'all' }
		| { formId: string; kitFormId: number }
		| { productId: string; at?: string; sameOffer?: false; via?: PurchaseVia }
		| { productId: string; couponId: string; sameOffer: true; via?: PurchaseVia }
		| EntitlementGrantedPayload
		| EntitlementRevokedPayload
		| DrovrPinnedTimezonePayload
		| DrovrContactDirectoryBirthPayload
		| DrovrContactProfilePayload
		| DrovrContactLinksPayload
		| DrovrContactOfferPayload
		| {
				valuePathSlug: string
				completedAt: string
				timezone: string
				timezoneSource: 'vercel-header' | 'fallback'
		  }
}

/**
 * Every email.completed ai-hero reports went out through Kit. drovr's own
 * PostShiba path marks its completions `postshiba`; per-provider telemetry
 * reads this.
 */
export const KIT_EMAIL_PROVIDER = 'kit' as const

export type DrovrShadowFact =
	| {
			kind: 'contact-created'
			contactId: string
			createdAt: string
			sourceLifecycle: string
			kitSubscriberId?: string
			/** Delivery lane override for bulk producers (see ContactCreationOptions). */
			deliverySource?: 'kit-directory-ingest'
	  }
	| {
			kind: 'contact-event'
			event: ContactEventRecord
	  }
	| {
			kind: 'side-effect-intent-completed'
			intent: SideEffectIntent
	  }
	| {
			kind: 'side-effect-intent-failed'
			intent: SideEffectIntent
	  }
	| {
			kind: 'course-completed'
			contactId: string
			valuePathSlug: string
			/** Historic course completion, retained in the exhaustion payload. */
			completedAt: string
			timezoneHeader?: string
			timezone?: DrovrPinnedTimezonePayload
			/**
			 * A paced backfill is born now, not at the historic completion.
			 * Constraining both overrides to this shape keeps the forward fact unchanged.
			 */
			backfill?: {
				occurredAt: string
				idempotencyKey: string
			}
	  }
	| {
			kind: 'course-exhausted'
			contactId: string
			valuePathSlug: string
			completedAt: string
			exhaustedAt: string
			timezone: DrovrPinnedTimezonePayload
	  }

// Lazy to keep database imports off pure fact mapping and host writes.
const readBirthOptOuts = async (contactIds: readonly string[]) => {
	const { readUnsubscribedValuePathContactIds } =
		await import('./drovr-value-path-birth-admission-live')
	return readUnsubscribedValuePathContactIds(contactIds)
}

type DrovrShadowEmitterConfig = {
	ingestUrl?: string
	/** Bearer key for the authority tenant. */
	authorityApiKey?: string
}

/**
 * Shadow-addressed events are retired before delivery. Every remaining
 * path uses the authority tenant's own bearer key.
 */
export function drovrApiKeyForTenant(
	tenantId: string,
	config: Pick<DrovrShadowEmitterConfig, 'authorityApiKey'> = {
		authorityApiKey: env.DROVR_API_KEY_ORG_AIHERO,
	},
): string | undefined {
	return tenantId === DROVR_AUTHORITY_TENANT_ID
		? config.authorityApiKey
		: undefined
}

type DrovrShadowEmitterOptions = {
	/** Batch local opt-out read; never a Kit API request. */
	readBirthOptOuts?: (
		contactIds: readonly string[],
	) => Promise<readonly string[]>
	config?: DrovrShadowEmitterConfig
	fetch?: typeof fetch
	info?: typeof log.info
	warn?: typeof log.warn
	timeoutMs?: number
	/**
	 * Rethrow a failed post after the warning. The dispatch fallback sets it
	 * so it can report the failure at error with the batch's replay keys;
	 * every other caller keeps the swallow.
	 */
	rethrow?: boolean
	/**
	 * The instant births are clamped at (row 201g). The dispatch fallback
	 * fixes it before it posts and captures the unsent with it, so the
	 * outbox replay posts the same bytes. Default: when this call starts.
	 */
	clampAt?: number
}

export function mapDrovrShadowFact(fact: DrovrShadowFact): DrovrShadowEvent[] {
	if (fact.kind === 'contact-created') {
		return [
			{
				tenantId: DROVR_AUTHORITY_TENANT_ID,
				contactId: fact.contactId,
				journeyId: DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
				type: 'contact.created',
				occurredAt: fact.createdAt,
				idempotencyKey: `directory:seed:${fact.contactId}`,
				payload: {
					createdAt: fact.createdAt,
					lifecycle: 'provisional',
					source: 'ai-hero',
					...(fact.kitSubscriberId
						? { kitSubscriberId: fact.kitSubscriberId }
						: {}),
					...(fact.sourceLifecycle
						? { sourceLifecycle: fact.sourceLifecycle }
						: {}),
				},
			},
		]
	}
	if (fact.kind === 'contact-event') {
		return mapContactEvent(fact.event)
	}
	if (fact.kind === 'side-effect-intent-completed') {
		return mapCompletedIntent(fact.intent)
	}
	if (fact.kind === 'side-effect-intent-failed') {
		return mapFailedIntent(fact.intent)
	}
	if (fact.kind === 'course-exhausted') {
		return mapCourseExhausted(fact)
	}
	return mapCourseCompleted(fact)
}

/** The contact a fact is about, whatever its shape. */
export function drovrShadowFactContactId(fact: DrovrShadowFact): string {
	if (fact.kind === 'contact-event') return fact.event.contactId
	if ('intent' in fact) return fact.intent.contactId
	return fact.contactId
}

export async function emitDrovrShadowFact(
	fact: DrovrShadowFact,
	options: DrovrShadowEmitterOptions = {},
): Promise<{ deferred: DrovrShadowEvent[] }> {
	return emitDrovrShadowEvents(mapDrovrShadowFact(fact), options)
}

/** Post already-mapped events directly, each with its tenant's key. */
export async function emitDrovrShadowEvents(
	events: readonly DrovrShadowEvent[],
	options: DrovrShadowEmitterOptions = {},
): Promise<{ deferred: DrovrShadowEvent[] }> {
	const config = options.config ?? {
		ingestUrl: env.DROVR_SHADOW_INGEST_URL,
		authorityApiKey: env.DROVR_API_KEY_ORG_AIHERO,
	}
	const ingestUrl = config.ingestUrl
	const deferred: DrovrShadowEvent[] = []
	if (!ingestUrl || events.length === 0) return { deferred }
	const clampAt = options.clampAt ?? Date.now()

	const fetcher = options.fetch ?? fetch
	const info = options.info ?? log.info
	const warn = options.warn ?? log.warn
	// Synthetic test principals never reach drovr, on any road.
	const deliverableEvents = withoutSyntheticContacts(events).kept.filter(
		(event) => event.tenantId !== DROVR_SHADOW_TENANT_ID,
	)
	const discarded = events.length - deliverableEvents.length
	if (discarded > 0) {
		await infoWithoutThrow(info, 'drovr.shadow.events_discarded', {
			tenantId: DROVR_SHADOW_TENANT_ID,
			count: discarded,
			deliveryLane: 'direct',
		})
	}
	if (deliverableEvents.length === 0) return { deferred }
	// Row 201g: one attempt, clamped at its start like every other road.
	const admitted = await admitValuePathBirths({
		events: deliverableEvents,
		read: options.readBirthOptOuts ?? readBirthOptOuts,
		info,
	})
	try {
		const apiKey = drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID, config)
		const blocked = apiKey && admitted.events.some(canAdmitDrovrContact)
			? await (await import('./contact-ownership-replay-live')).replayBeforeDrovrBirths({
					events: admitted.events, config: { ingestUrl, apiKey, fetcher }, clampAt,
				})
			: new Set<string>()
		const eligible = admitted.events.filter((event) => {
			if (!canAdmitDrovrContact(event) || !blocked.has(event.contactId)) return true
			deferred.push(event)
			return false
		})
		const clamped = clampBirths(eligible, clampAt)
		await logClampedBirths(clamped, 'single', info)
		await Promise.all(
			clamped.events.map(async (event) => {
				const apiKey = drovrApiKeyForTenant(event.tenantId, config)
				if (!apiKey) {
					await warnWithoutThrow(warn, 'drovr.shadow.tenant_key_missing', {
						tenantId: event.tenantId,
						idempotencyKey: event.idempotencyKey,
					})
					return
				}
				await postDrovrShadowEvent({
					event,
					config: { ingestUrl, apiKey },
					fetcher,
					warn,
					timeoutMs: options.timeoutMs ?? 3000,
				})
			}),
		)
	} catch (error) {
		await warnWithoutThrow(warn, 'drovr.shadow.emit_failed', {
			eventCount: deliverableEvents.length,
			error: error instanceof Error ? error.message : String(error),
		})
		if (options.rethrow) throw error
	}
	return { deferred }
}

/**
 * The dispatch fallback's direct post (row 204): like emitDrovrShadowEvents,
 * but it answers with the events drovr did not take (5xx, 409
 * event-not-live, network, timeout), so the caller can outbox them instead
 * of losing them. A 4xx stays final and warned, except for a stop (row
 * 204c): a refused stop is answered too, so it is outboxed (its gate closes
 * at once) and the replay's re-post holds it for a human, or settles it if
 * it was an owner copy never born there. A failed birth-admission read throws
 * before posting; dispatch catches it and outboxes the batch for recovery.
 */
export async function deliverDrovrShadowEventsDirect(
	events: readonly DrovrShadowEvent[],
	options: DrovrShadowEmitterOptions = {},
): Promise<DrovrShadowEvent[]> {
	const config = options.config ?? {
		ingestUrl: env.DROVR_SHADOW_INGEST_URL,
		authorityApiKey: env.DROVR_API_KEY_ORG_AIHERO,
	}
	const ingestUrl = config.ingestUrl
	if (!ingestUrl || events.length === 0) return []
	const clampAt = options.clampAt ?? Date.now()
	const info = options.info ?? log.info
	const warn = options.warn ?? log.warn
	// Synthetic test principals never reach drovr, on any road.
	const deliverableEvents = withoutSyntheticContacts(events).kept.filter(
		(event) => event.tenantId !== DROVR_SHADOW_TENANT_ID,
	)
	const discarded = events.length - deliverableEvents.length
	if (discarded > 0) {
		await infoWithoutThrow(info, 'drovr.shadow.events_discarded', {
			tenantId: DROVR_SHADOW_TENANT_ID,
			count: discarded,
			deliveryLane: 'direct',
		})
	}
	const admitted = await admitValuePathBirths({
		events: deliverableEvents,
		read: options.readBirthOptOuts ?? readBirthOptOuts,
		info,
	})
	const unsent: DrovrShadowEvent[] = []
	const fetcher = options.fetch ?? fetch
	const authorityKey = drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID, config)
	const blocked = authorityKey && admitted.events.some(canAdmitDrovrContact)
		? await (await import('./contact-ownership-replay-live')).replayBeforeDrovrBirths({
				events: admitted.events, config: { ingestUrl, apiKey: authorityKey, fetcher }, clampAt,
			})
		: new Set<string>()
	await Promise.all(
		admitted.events.map(async (event) => {
			const apiKey = drovrApiKeyForTenant(event.tenantId, config)
			if (!apiKey) {
				await warnWithoutThrow(warn, 'drovr.shadow.tenant_key_missing', {
					tenantId: event.tenantId,
					idempotencyKey: event.idempotencyKey,
				})
				return
			}
			if (canAdmitDrovrContact(event) && blocked.has(event.contactId)) {
				unsent.push(event)
				return
			}
			const outcome = await postSingleDrovrEvent({
				event,
				config: { ingestUrl, apiKey, fetcher },
				timeoutMs: options.timeoutMs ?? 3000,
				clampAt,
				info,
			})
			if (outcome.status === 'failed') {
				await warnWithoutThrow(warn, 'drovr.shadow.unaccepted_response', {
					status: outcome.httpStatus,
					reason: outcome.reason,
					journeyId: event.journeyId,
					type: event.type,
					idempotencyKey: event.idempotencyKey,
				})
				unsent.push(event)
			}
			if (outcome.status === 'rejected') {
				await warnWithoutThrow(warn, 'drovr.shadow.rejected', {
					status: outcome.httpStatus,
					journeyId: event.journeyId,
					type: event.type,
					idempotencyKey: event.idempotencyKey,
					problem: outcome.problem,
				})
				if (isOutboxStop({ eventType: event.type })) unsent.push(event)
			}
		}),
	)
	return unsent
}

export function emitDrovrShadowFactSafely(fact: DrovrShadowFact): void {
	try {
		void emitDrovrShadowFact(fact).catch(() => undefined)
	} catch {
		// Shadow telemetry must never escape into the authoritative host flow.
	}
}

function mapContactEvent(event: ContactEventRecord): DrovrShadowEvent[] {
	const base = {
		tenantId: DROVR_SHADOW_TENANT_ID,
		contactId: event.contactId,
		occurredAt: event.occurredAt,
		idempotencyKey: contactEventIdempotencyKey(event),
	}

	switch (event.eventType) {
		case 'skills-newsletter.subscribed':
			return [
				// The verified signed-in click replaces Kit's activation fold.
				// This is directory confirmation, not a DOI/form-consent row or a
				// resubscribe lift. A stop still owns admission and directory guards.
				...(event.provider === 'ai-hero' &&
				 event.providerEventId.startsWith('skills-form:9376133:contact:')
					? [{
							...base,
							tenantId: DROVR_AUTHORITY_TENANT_ID,
							journeyId: DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
							type: 'contact.confirmed' as const,
							idempotencyKey: `${base.idempotencyKey}:directory-confirmed`,
						}]
					: []),
				{
					...base,
					journeyId: DROVR_SKILLS_COURSE_JOURNEY_ID,
					type: 'contact.created',
				},
			]
		// Ownership assigned to drovr is the named journey's birth in the
		// authority tenant. The discriminator prevents an evergreen finisher
		// assignment from birthing a phantom skills-course actor.
		case 'journey.owner.assigned': {
			const journeyId = ownerAssignmentJourneyId(event.providerEventId)
			if (!journeyId) return []
			return [
				{
					...base,
					tenantId: DROVR_AUTHORITY_TENANT_ID,
					journeyId,
					type: 'contact.created',
				},
			]
		}
		case 'value-path.answer-selected': {
			if (event.payloadSummary.clickIntent === 'record') return []
			const emailResourceId = answeredEmailResourceIdFromKeywords(
				event.payloadSummary.keywords,
			)
			if (!emailResourceId) return []
			const nextEmailResourceId = teamSwitchEmailResourceId(
				emailResourceId,
				event.payloadSummary.nextEmailResourceId,
			)
			return [
				{
					...base,
					journeyId: DROVR_SKILLS_COURSE_JOURNEY_ID,
					type: 'value-path.answer-selected',
					payload: {
						emailResourceId,
						...(nextEmailResourceId ? { nextEmailResourceId } : {}),
						...(event.payloadSummary.clickIntent === 'deferred' &&
						process.env.DROVR_FORWARD_DEFERRED !== 'false' &&
						process.env.DROVR_FORWARD_DEFERRED !== '0'
							? { clickIntent: 'deferred' as const }
							: {}),
						...(event.payloadSummary.answer !== undefined
							? { answer: event.payloadSummary.answer }
							: {}),
						...(event.payloadSummary.surveyId !== undefined
							? { surveyId: event.payloadSummary.surveyId }
							: {}),
					},
				},
			]
		}
		case 'contact.unsubscribed':
			return bothJourneys(base, 'contact.unsubscribed')
		// No shadow journey takes these; the directory stop writes drovr's
		// suppression row (mig-10, 2026-09-27).
		case 'contact.bounced':
		case 'contact.complained':
			return [directoryStop(base, event.eventType)]
		case 'purchase.recorded': {
			const productId = purchaseProductId(event.payloadSummary.keywords)
			if (!productId) return []
			// Only the evergreen journey hears which offer converted: value-path's
			// purchaseIsSameOffer guard reads sameOffer as its own offer's.
			const evergreenOffer = evergreenOfferRedemption(event.domainPayload)
			const via = purchaseVia(event.domainPayload)
			const payload = event.domainPayload
			const suppressNewsletterBirth =
				payload &&
				typeof payload === 'object' &&
				'suppressNewsletterBirth' in payload &&
				payload.suppressNewsletterBirth === true
			return [
				...bothJourneys(base, 'purchase.recorded', {
					productId,
					...(via ? { via } : {}),
				}).map(
					(shadowEvent) =>
						evergreenOffer &&
						shadowEvent.journeyId === DROVR_EVERGREEN_OFFER_JOURNEY_ID
							? {
									...shadowEvent,
									payload: { productId, ...evergreenOffer, ...(via ? { via } : {}) },
								}
							: shadowEvent,
				),
				// Transfers and restricted claims retain every buyer-status fact
				// above, but neither starts the weekly newsletter.
				...(via === 'transfer' || suppressNewsletterBirth
					? []
					: [
							shadowNewsletterBirth({
								contactId: event.contactId,
								occurredAt: event.occurredAt,
								timezone:
									pinnedTimezonePayloadFromUnknown(event.domainPayload) ??
									fallbackPinnedTimezone(),
							}),
						]),
			]
		}
		// An included grant is ownership, like a purchase: the directory copy
		// is what drovr's ownership read finds, and the evergreen copy reaches
		// an owned pitch actor through owner fan-out. No newsletter birth.
		case 'entitlement.granted':
		case 'entitlement.revoked': {
			const payload = entitlementPayload(event.eventType, event.domainPayload)
			if (!payload) return []
			return [
				{
					...base,
					journeyId: DROVR_EVERGREEN_OFFER_JOURNEY_ID,
					type: event.eventType,
					payload,
				},
				{
					...base,
					tenantId: DROVR_AUTHORITY_TENANT_ID,
					journeyId: DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
					type: event.eventType,
					payload,
				},
			]
		}
		default:
			return []
	}
}

// Only these rows fail terminally. A failed list.unsubscribe row is a retry
// (drovr-list-unsubscribe.ts), and a failure event would close its intent.
const TERMINALLY_FAILING_INTENT_TYPES: ReadonlySet<string> = new Set([
	'issue-evergreen-coupon',
	'send-evergreen-email',
	'subscribe-evergreen-list',
	'send-shadow-newsletter-email',
	'send-value-path-email',
])

function mapFailedIntent(intent: SideEffectIntent): DrovrShadowEvent[] {
	if (intent.provider !== 'kit' || intent.status !== 'failed') return []
	if (!TERMINALLY_FAILING_INTENT_TYPES.has(intent.type)) return []
	const owner = intent.metadata.drovr
	if (!owner || typeof owner !== 'object') return []
	const record = owner as Record<string, unknown>
	const tenantId = stringValue(record.tenantId)
	const journeyId = stringValue(record.journeyId)
	const intentKey = stringValue(record.intentKey)
	const failedAt = stringValue(intent.metadata.failedAt)
	if (
		(tenantId !== DROVR_SHADOW_TENANT_ID &&
			tenantId !== DROVR_AUTHORITY_TENANT_ID) ||
		!intentKey ||
		!failedAt || !Number.isFinite(Date.parse(failedAt)) ||
		(journeyId !== DROVR_EVERGREEN_OFFER_JOURNEY_ID &&
			journeyId !== DROVR_SKILLS_COURSE_JOURNEY_ID &&
			journeyId !== DROVR_SHADOW_NEWSLETTER_JOURNEY_ID) ||
		(intent.type === 'issue-evergreen-coupon' && journeyId !== DROVR_EVERGREEN_OFFER_JOURNEY_ID)
	) return []
	return [{
		tenantId,
		contactId: intent.contactId,
		journeyId,
		type: intent.type === 'issue-evergreen-coupon' ? 'coupon.failed' : 'intent.failed',
		occurredAt: failedAt,
		idempotencyKey: `completion:${intentKey}`,
		payload: drovrFailureReason(intent),
	}]
}

function mapCompletedIntent(intent: SideEffectIntent): DrovrShadowEvent[] {
	if (intent.provider !== 'kit' || intent.status !== 'completed') return []
	// Sequence sends complete to their owning actor only: the shadow's
	// actors run their own log executor and never hear from us.
	if (intent.type === 'send-shadow-newsletter-email') {
		const completion = drovrShadowNewsletterCompletion(intent)
		return completion ? [completion] : []
	}
	if (
		intent.type === 'send-evergreen-email' ||
		intent.type === 'issue-evergreen-coupon' ||
		intent.type === 'subscribe-evergreen-list'
	) {
		const completion = drovrEvergreenCompletion(intent)
		if (!completion) return []
		const newsletterBirth =
			intent.type === 'subscribe-evergreen-list' &&
			stringValue(intent.metadata.list) === 'shadow-newsletter'
				? shadowNewsletterBirth({
						contactId: intent.contactId,
						occurredAt: completion.occurredAt,
						timezone:
							pinnedTimezonePayloadFromUnknown(intent.metadata) ??
							fallbackPinnedTimezone(),
					})
				: undefined
		return newsletterBirth ? [completion, newsletterBirth] : [completion]
	}
	if (intent.type !== 'send-value-path-email') return []
	const completedAt = valuePathIntentCompletedAt(intent)
	const sourceEmailResourceId = stringValue(intent.metadata.emailResourceId)
	const emailResourceId = sourceEmailResourceId
		? canonicalSkillsEmailResourceId(sourceEmailResourceId)
		: undefined
	if (!completedAt || !sourceEmailResourceId || !emailResourceId) return []

	const shadowCompletion: DrovrShadowEvent = {
		tenantId: DROVR_SHADOW_TENANT_ID,
		contactId: intent.contactId,
		journeyId: DROVR_SKILLS_COURSE_JOURNEY_ID,
		type: 'email.completed',
		occurredAt: completedAt,
		idempotencyKey: `aihero:intent-completed:${intent.id}`,
		payload: { emailResourceId, provider: KIT_EMAIL_PROVIDER },
	}
	// An intent drovr planned completes back to the tenant that owns it,
	// keyed the way drovr's own executors key completions. The shadow hears
	// it too, so the shadow actor of an owned contact keeps mirroring
	// instead of sitting at pending and tripping the pending-intent alert.
	const ownerCompletion = drovrOwnedCompletion(intent)
	return ownerCompletion
		? [ownerCompletion, shadowCompletion]
		: [shadowCompletion]
}

function drovrShadowNewsletterCompletion(
	intent: SideEffectIntent,
): DrovrShadowEvent | undefined {
	const owner = intent.metadata.drovr
	if (!owner || typeof owner !== 'object') return undefined
	const record = owner as Record<string, unknown>
	const tenantId = stringValue(record.tenantId)
	const journeyId = stringValue(record.journeyId)
	const intentKey = stringValue(record.intentKey)
	const catalogRevision = stringValue(intent.metadata.catalogRevision)
	const messageId = stringValue(intent.metadata.messageId)
	const completedAt =
		stringValue(intent.completedAt) ?? stringValue(intent.metadata.completedAt)
	if (
		!intentKey ||
		!completedAt ||
		!messageId ||
		!catalogRevision ||
		(tenantId !== DROVR_SHADOW_TENANT_ID &&
			tenantId !== DROVR_AUTHORITY_TENANT_ID) ||
		journeyId !== DROVR_SHADOW_NEWSLETTER_JOURNEY_ID
	) {
		return undefined
	}
	return {
		tenantId,
		contactId: intent.contactId,
		journeyId: DROVR_SHADOW_NEWSLETTER_JOURNEY_ID,
		type: 'email.completed',
		occurredAt: completedAt,
		idempotencyKey: `completion:${intentKey}`,
		payload: { messageId, provider: KIT_EMAIL_PROVIDER },
	}
}

function drovrEvergreenCompletion(
	intent: SideEffectIntent,
): DrovrShadowEvent | undefined {
	const owner = intent.metadata.drovr
	if (!owner || typeof owner !== 'object') return undefined
	const record = owner as Record<string, unknown>
	const tenantId = stringValue(record.tenantId)
	const intentKey = stringValue(record.intentKey)
	const completedAt =
		stringValue(intent.completedAt) ?? stringValue(intent.metadata.completedAt)
	if (
		!intentKey ||
		!completedAt ||
		(tenantId !== DROVR_SHADOW_TENANT_ID &&
			tenantId !== DROVR_AUTHORITY_TENANT_ID) ||
		stringValue(record.journeyId) !== DROVR_EVERGREEN_OFFER_JOURNEY_ID
	) {
		return undefined
	}
	const base = {
		tenantId,
		contactId: intent.contactId,
		journeyId: DROVR_EVERGREEN_OFFER_JOURNEY_ID,
		occurredAt: completedAt,
		idempotencyKey: `completion:${intentKey}`,
	}
	if (intent.type === 'issue-evergreen-coupon') {
		const couponId = stringValue(intent.metadata.couponId)
		const expiresAt = stringValue(intent.metadata.expiresAt)
		if (!couponId || !expiresAt) return undefined
		return {
			...base,
			type: 'coupon.issued',
			payload: { couponId, expiresAt },
		}
	}
	if (intent.type === 'subscribe-evergreen-list') {
		const list = stringValue(intent.metadata.list)
		if (!list) return undefined
		// The shadow-newsletter handoff closes the journey; any other list
		// completes generically, mirroring drovr's own log executor.
		return {
			...base,
			type: list === 'shadow-newsletter' ? 'shadow.entered' : 'list.subscribed',
			payload: { list },
		}
	}
	const messageId = stringValue(intent.metadata.messageId)
	if (!messageId) return undefined
	return {
		...base,
		type: 'email.completed',
		payload: { messageId, provider: KIT_EMAIL_PROVIDER },
	}
}

function drovrOwnedCompletion(
	intent: SideEffectIntent,
): DrovrShadowEvent | undefined {
	const owner = intent.metadata.drovr
	if (!owner || typeof owner !== 'object') return undefined
	const record = owner as Record<string, unknown>
	const tenantId = stringValue(record.tenantId)
	const journeyId = stringValue(record.journeyId)
	const intentKey = stringValue(record.intentKey)
	const completedAt = valuePathIntentCompletedAt(intent)
	const sourceEmailResourceId = stringValue(intent.metadata.emailResourceId)
	const emailResourceId = sourceEmailResourceId
		? canonicalSkillsEmailResourceId(sourceEmailResourceId)
		: undefined
	if (
		!tenantId ||
		!journeyId ||
		!intentKey ||
		!completedAt ||
		!emailResourceId ||
		(tenantId !== DROVR_SHADOW_TENANT_ID &&
			tenantId !== DROVR_AUTHORITY_TENANT_ID) ||
		(journeyId !== DROVR_SKILLS_COURSE_JOURNEY_ID &&
			journeyId !== DROVR_EVERGREEN_OFFER_JOURNEY_ID)
	) {
		return undefined
	}
	return {
		tenantId,
		contactId: intent.contactId,
		journeyId,
		type: 'email.completed',
		occurredAt: completedAt,
		idempotencyKey: `completion:${intentKey}`,
		payload: { emailResourceId, provider: KIT_EMAIL_PROVIDER },
	}
}

function mapCourseCompleted(
	fact: Extract<DrovrShadowFact, { kind: 'course-completed' }>,
): DrovrShadowEvent[] {
	const timezone = courseCompletionTimezone(fact.timezoneHeader, fact.timezone)
	const evergreenPayload = {
		valuePathSlug: fact.valuePathSlug,
		completedAt: fact.completedAt,
		timezone: timezone.value,
		timezoneSource: timezone.source,
	}
	if (fact.backfill) {
		return [
			{
				tenantId: DROVR_AUTHORITY_TENANT_ID,
				contactId: fact.contactId,
				journeyId: DROVR_EVERGREEN_OFFER_JOURNEY_ID,
				type: 'course.sequence-exhausted',
				occurredAt: fact.backfill.occurredAt,
				idempotencyKey: fact.backfill.idempotencyKey,
				payload: evergreenPayload,
			},
		]
	}
	const completionBase = {
		tenantId: DROVR_SHADOW_TENANT_ID,
		contactId: fact.contactId,
		type: 'course.sequence-exhausted' as const,
		occurredAt: fact.completedAt,
		idempotencyKey: `aihero:completion:${fact.contactId}:${fact.valuePathSlug}`,
	}
	return [
		{
			...completionBase,
			journeyId: DROVR_SKILLS_COURSE_JOURNEY_ID,
		},
		{
			...completionBase,
			journeyId: DROVR_EVERGREEN_OFFER_JOURNEY_ID,
			payload: evergreenPayload,
		},
		shadowNewsletterBirth({
			contactId: fact.contactId,
			occurredAt: fact.completedAt,
			timezone: {
				timezone: timezone.value,
				timezoneSource: timezone.source,
			},
		}),
	]
}

function shadowNewsletterBirthIdempotencyKey(contactId: string) {
	return `contact:${DROVR_SHADOW_TENANT_ID}:${contactId}:shadow-newsletter:birth`
}

function shadowNewsletterBirth(args: {
	contactId: string
	occurredAt: string
	timezone: DrovrPinnedTimezonePayload
}): DrovrShadowEvent {
	return {
		tenantId: DROVR_SHADOW_TENANT_ID,
		contactId: args.contactId,
		journeyId: DROVR_SHADOW_NEWSLETTER_JOURNEY_ID,
		type: 'contact.created',
		occurredAt: args.occurredAt,
		idempotencyKey: shadowNewsletterBirthIdempotencyKey(args.contactId),
		payload: args.timezone,
	}
}

function fallbackPinnedTimezone(): DrovrPinnedTimezonePayload {
	return {
		timezone: DROVR_FALLBACK_TIMEZONE,
		timezoneSource: 'fallback',
	}
}

/** The zone evidence a record carries, directly or on a known nested key. */
export function pinnedTimezonePayloadFromUnknown(
	value: unknown,
): DrovrPinnedTimezonePayload | undefined {
	if (!value || typeof value !== 'object') return undefined
	const record = value as Record<string, unknown>
	const candidate = record.timezone ?? record.timeZone
	if (typeof candidate === 'string') {
		const parsed = parseIanaTimeZone(candidate)
		if (parsed?.ok) {
			return {
				timezone: parsed.value,
				timezoneSource:
					record.timezoneSource === 'vercel-header' ||
					record.type === 'BrowserEntryHeader'
						? 'vercel-header'
						: 'fallback',
			}
		}
	}
	for (const key of [
		'courseDeadlineTimeZone',
		'deadlineTimeZone',
		'coursePayload',
		'payload',
	]) {
		const nested = pinnedTimezonePayloadFromUnknown(record[key])
		if (nested) return nested
	}
	return undefined
}

function mapCourseExhausted(
	fact: Extract<DrovrShadowFact, { kind: 'course-exhausted' }>,
): DrovrShadowEvent[] {
	const timezone = courseCompletionTimezone(undefined, fact.timezone)
	const completionBase = {
		tenantId: DROVR_SHADOW_TENANT_ID,
		contactId: fact.contactId,
		occurredAt: fact.exhaustedAt,
		idempotencyKey: `aihero:exhaustion:${fact.contactId}:${fact.valuePathSlug}`,
	}
	return [
		{
			...completionBase,
			journeyId: DROVR_SKILLS_COURSE_JOURNEY_ID,
			type: 'course.sequence-exhausted',
		},
		{
			...completionBase,
			journeyId: DROVR_EVERGREEN_OFFER_JOURNEY_ID,
			type: 'course.sequence-exhausted',
			payload: {
				valuePathSlug: fact.valuePathSlug,
				completedAt: fact.completedAt,
				timezone: timezone.value,
				timezoneSource: timezone.source,
			},
		},
		shadowNewsletterBirth({
			contactId: fact.contactId,
			occurredAt: fact.exhaustedAt,
			timezone: {
				timezone: timezone.value,
				timezoneSource: timezone.source,
			},
		}),
	]
}

function bothJourneys(
	base: Pick<
		DrovrShadowEvent,
		'tenantId' | 'contactId' | 'occurredAt' | 'idempotencyKey'
	>,
	type: 'contact.unsubscribed' | 'purchase.recorded',
	payload?: { productId: string; via?: PurchaseVia },
): DrovrShadowEvent[] {
	const shadowJourneys = [
		DROVR_SKILLS_COURSE_JOURNEY_ID,
		DROVR_EVERGREEN_OFFER_JOURNEY_ID,
	] as const
	const shadowEvents = shadowJourneys.map((journeyId) => ({
		...base,
		journeyId,
		type,
		...(payload ? { payload } : {}),
	}))
	// Every stop also reaches org-aihero's directory, owned or not: drovr
	// writes its scope-all suppression row from it before folding, and a
	// contact that drovr owns only later is already suppressed.
	if (type === 'contact.unsubscribed')
		return [...shadowEvents, directoryStop(base, type)]
	if (type !== 'purchase.recorded') return shadowEvents
	return [
		...shadowEvents,
		{
			...base,
			tenantId: DROVR_AUTHORITY_TENANT_ID,
			journeyId: DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
			type,
			...(payload ? { payload } : {}),
		},
	]
}

/**
 * A stop for org-aihero's contact directory under the contact event's own
 * key (drovr keys events by tenant, contact, journey and key, so it never
 * collides with the shadow copies). The live emitter and the contact-sync
 * backfill both send exactly this, so a re-send dedupes.
 */
function directoryStop(
	base: Pick<DrovrShadowEvent, 'contactId' | 'occurredAt' | 'idempotencyKey'>,
	type: 'contact.unsubscribed' | 'contact.bounced' | 'contact.complained',
): DrovrShadowEvent {
	return {
		tenantId: DROVR_AUTHORITY_TENANT_ID,
		contactId: base.contactId,
		journeyId: DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
		type,
		occurredAt: base.occurredAt,
		idempotencyKey: base.idempotencyKey,
	}
}

function ownerAssignmentJourneyId(
	providerEventId: string,
): DrovrJourneyId | undefined {
	if (providerEventId.endsWith(`:${DROVR_SKILLS_COURSE_JOURNEY_ID}`)) {
		return DROVR_SKILLS_COURSE_JOURNEY_ID
	}
	if (providerEventId.endsWith(`:${DROVR_EVERGREEN_OFFER_JOURNEY_ID}`)) {
		return DROVR_EVERGREEN_OFFER_JOURNEY_ID
	}
	return undefined
}

function contactEventIdempotencyKey(event: ContactEventRecord) {
	const sourceKey = event.semanticIdempotencyKey.trim()
	if (sourceKey.length > 0 && !containsEmailAddress(sourceKey)) {
		return `aihero:${sourceKey}`
	}
	return `aihero:contact-event:${event.id}`
}

function containsEmailAddress(value: string) {
	return /[^\s@]+@[^\s@]+\.[^\s@]+/.test(value)
}

const SKILLS_INDIVIDUAL_SLUG = 'ai-hero-skills-workflow'
const SKILLS_TEAM_SLUG = 'ai-hero-skills-team-workflow'

/**
 * drovr v13 runs both tracks in one actor and matches an answer on the
 * answered email's own id, so a team answer keeps its team id. Folding it
 * to the individual id matches nothing on the team track. Completions still
 * fold through canonicalSkillsEmailResourceId on purpose: value-path is 100%
 * PostShiba, so no team send completes through Kit.
 */
function answeredEmailResourceIdFromKeywords(keywords: string[]) {
	for (const keyword of keywords) {
		const match = keyword.match(/(team-)?email-(\d+)$/)
		if (!match) continue
		const position = Number(match[2])
		if (!Number.isSafeInteger(position) || position < 0) continue
		return match[1]
			? `${SKILLS_TEAM_SLUG}.team-email-${position}`
			: `${SKILLS_INDIVIDUAL_SLUG}.email-${position}`
	}
	return undefined
}

/**
 * drovr v13's team switch fires only when the answer names the team email
 * one position on from an individual email. Anything else is dropped, so
 * every other answer folds exactly as before.
 */
function teamSwitchEmailResourceId(
	answered: string,
	next: string | undefined,
): string | undefined {
	const from = answered.match(/^ai-hero-skills-workflow\.email-(\d+)$/)
	const to = next?.match(/^ai-hero-skills-team-workflow\.team-email-(\d+)$/)
	if (!from || !to) return undefined
	return Number(to[1]) === Number(from[1]) + 1 ? next : undefined
}

function canonicalSkillsEmailResourceId(value: string) {
	const match = value.match(/(?:team-)?email-(\d+)$/)
	if (!match) return undefined
	const position = Number(match[1])
	if (!Number.isSafeInteger(position) || position < 0) return undefined
	return `ai-hero-skills-workflow.email-${position}`
}

/** How a purchase fact came to be on this contact. Absent means checkout. */
export type PurchaseVia = 'checkout' | 'transfer'

function purchaseVia(domainPayload: unknown): 'transfer' | undefined {
	if (!domainPayload || typeof domainPayload !== 'object') return undefined
	return (domainPayload as Record<string, unknown>).via === 'transfer'
		? 'transfer'
		: undefined
}

function evergreenOfferRedemption(
	domainPayload: unknown,
): { couponId: string; sameOffer: true } | undefined {
	if (!domainPayload || typeof domainPayload !== 'object') return undefined
	const offer = (domainPayload as Record<string, unknown>).evergreenOffer
	if (!offer || typeof offer !== 'object') return undefined
	const { couponId, sameOffer } = offer as Record<string, unknown>
	return typeof couponId === 'string' &&
		couponId.startsWith('eoj-coupon:') &&
		sameOffer === true
		? { couponId, sameOffer }
		: undefined
}

function entitlementPayload(
	type: 'entitlement.granted' | 'entitlement.revoked',
	domainPayload: unknown,
): EntitlementGrantedPayload | EntitlementRevokedPayload | undefined {
	if (!domainPayload || typeof domainPayload !== 'object') return undefined
	const value = (domainPayload as Record<string, unknown>).entitlement
	if (!value || typeof value !== 'object') return undefined
	const { entitlementId, productId, viaProductId, bundlePolicy } =
		value as Record<string, unknown>
	const text = (candidate: unknown) =>
		typeof candidate === 'string' && candidate.length > 0
			? candidate
			: undefined
	const id = text(entitlementId)
	if (!id) return undefined
	if (type === 'entitlement.revoked') return { entitlementId: id }
	const product = text(productId)
	if (!product) return undefined
	const via = text(viaProductId)
	const policy = text(bundlePolicy)
	return {
		entitlementId: id,
		productId: product,
		...(via ? { viaProductId: via } : {}),
		...(policy ? { bundlePolicy: policy } : {}),
	}
}

function purchaseProductId(keywords: string[]) {
	const markerIndex = keywords.indexOf('purchase-recorded')
	if (markerIndex < 0) return undefined
	const value = keywords[markerIndex + 1]
	return value && !value.startsWith('status-') ? value : undefined
}

function courseCompletionTimezone(
	headerValue?: string,
	pinned?: DrovrPinnedTimezonePayload,
): { value: string; source: DrovrPinnedTimezonePayload['timezoneSource'] } {
	if (pinned) {
		const parsedPinned = parseIanaTimeZone(pinned.timezone)
		if (parsedPinned.ok) {
			return {
				value: parsedPinned.value,
				source:
					pinned.timezoneSource === 'vercel-header'
						? 'vercel-header'
						: 'fallback',
			}
		}
	}
	const parsed = headerValue ? parseIanaTimeZone(headerValue) : undefined
	return parsed?.ok
		? { value: parsed.value, source: 'vercel-header' as const }
		: { value: DROVR_FALLBACK_TIMEZONE, source: 'fallback' as const }
}

async function postDrovrShadowEvent(args: {
	event: DrovrShadowEvent
	config: DrovrDeliveryConfig
	fetcher: typeof fetch
	warn: typeof log.warn
	timeoutMs: number
}) {
	const controller = new AbortController()
	const timeout = setTimeout(() => controller.abort(), args.timeoutMs)
	try {
		const response = await args.fetcher(args.config.ingestUrl, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${args.config.apiKey}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify(args.event),
			signal: controller.signal,
		})
		if (response.status === 200 || response.status === 202) {
			await response.json()
			return
		}

		if (response.status >= 400 && response.status < 500) {
			await warnWithoutThrow(args.warn, 'drovr.shadow.rejected', {
				status: response.status,
				journeyId: args.event.journeyId,
				type: args.event.type,
				idempotencyKey: args.event.idempotencyKey,
				problem: await boundedResponseBody(response),
			})
			return
		}

		await warnWithoutThrow(args.warn, 'drovr.shadow.unaccepted_response', {
			status: response.status,
			journeyId: args.event.journeyId,
			type: args.event.type,
			idempotencyKey: args.event.idempotencyKey,
		})
	} finally {
		clearTimeout(timeout)
	}
}

async function boundedResponseBody(response: Response) {
	const text = (await response.text()).slice(0, 4096)
	if (text.length === 0) return null
	try {
		return JSON.parse(text) as unknown
	} catch {
		return text
	}
}

async function infoWithoutThrow(
	info: typeof log.info,
	event: string,
	data: Record<string, unknown>,
) {
	try {
		await info(event, data)
	} catch {
		// Logging cannot make shadow delivery authoritative.
	}
}

async function warnWithoutThrow(
	warn: typeof log.warn,
	event: string,
	data: Record<string, unknown>,
) {
	try {
		await warn(event, data)
	} catch {
		// Logging cannot make shadow delivery authoritative.
	}
}

function stringValue(value: unknown) {
	return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * What one delivery attempt concluded. `accepted` is drovr's 200/202;
 * `rejected` is a 4xx problem detail, final by contract (replaying the
 * same idempotency key cannot change the answer); `failed` is anything
 * transient (5xx, network, timeout) and is the only outcome worth a retry.
 */
export type DrovrDeliveryOutcome =
	| { status: 'accepted' }
	| { status: 'rejected'; httpStatus: number; problem: unknown }
	| {
			status: 'failed'
			reason: string
			httpStatus?: number
			/** drovr's Retry-After on a 5xx, in milliseconds. */
			retryAfterMs?: number
	  }

export type DrovrDeliveryConfig = { ingestUrl: string; apiKey: string; fetcher?: typeof fetch; signal?: AbortSignal }

/**
 * Post one event and report the outcome instead of swallowing it. The
 * durable delivery function builds its retry decision on this; the legacy
 * fire-and-forget path above keeps its own warnings.
 */
export function canAdmitDrovrContact(event: DrovrShadowEvent): boolean {
	if (event.tenantId !== DROVR_AUTHORITY_TENANT_ID) return false
	if (isOutboxBirth({ endpoint: 'events', journeyId: event.journeyId, eventType: event.type })) return true
	// Drovr can implicitly birth a directory contact on these events even
	// when the explicit birth's Inngest run or outbox retry is still queued.
	return (
		event.journeyId === DROVR_CONTACT_DIRECTORY_JOURNEY_ID &&
		(event.type === 'contact.profile.updated' ||
			event.type === 'contact.confirmed' ||
			event.type === 'contact.links.issued')
	)
}

type SingleDrovrDeliveryArgs = {
	event: DrovrShadowEvent
	beforeBirths?: BeforeDrovrBirths
	config: DrovrDeliveryConfig
	fetcher?: typeof fetch
	timeoutMs?: number
	/**
	 * Row 201g: a sending-journey birth reaches drovr dated no earlier than
	 * 5 minutes before this instant: the event's first send, the same on
	 * every retry and replay (see `clampBirths`).
	 */
	clampAt: number
	info?: typeof log.info
}

export async function deliverDrovrShadowEvent(args: SingleDrovrDeliveryArgs): Promise<DrovrDeliveryOutcome> {
	if (canAdmitDrovrContact(args.event)) {
		try {
			const beforeBirths = args.beforeBirths ?? (await import('./contact-ownership-replay-live')).replayBeforeDrovrBirths
			const blocked = await beforeBirths({ events: [args.event], config: { ...args.config, fetcher: args.fetcher ?? args.config.fetcher }, clampAt: args.clampAt })
			if (blocked?.has(args.event.contactId)) {
				return { status: 'failed', reason: 'contact ownership replay failed before birth' }
			}
		} catch {
			return { status: 'failed', reason: 'contact ownership replay failed before birth' }
		}
	}
	return postSingleDrovrEvent(args)
}

async function postSingleDrovrEvent(args: Omit<SingleDrovrDeliveryArgs, 'beforeBirths'>): Promise<DrovrDeliveryOutcome> {
	const fetcher = args.fetcher ?? args.config.fetcher ?? fetch
	const clamped = clampBirths([args.event], args.clampAt)
	await logClampedBirths(clamped, 'single', args.info)
	const controller = new AbortController()
	const upstream = args.config.signal
	const abort = () => controller.abort()
	if (upstream?.aborted) abort()
	else upstream?.addEventListener('abort', abort, { once: true })
	const timeout = setTimeout(abort, args.timeoutMs ?? 10_000)
	try {
		const response = await fetcher(args.config.ingestUrl, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${args.config.apiKey}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify(clamped.events[0]),
			signal: controller.signal,
		})
		if (response.status === 200 || response.status === 202) {
			// Accepted is decided by the status alone. The body is never read,
			// so an oversized or stalled body cannot turn an accepted event
			// into a retried one.
			return { status: 'accepted' }
		}
		const retryAfterMs = parseRetryAfterMs(
			response.headers?.get?.('retry-after'),
			Date.now(),
		)
		const retryAfter = retryAfterMs === undefined ? {} : { retryAfterMs }
		if (response.status >= 400 && response.status < 500) {
			const problem = await boundedProblemBody(response)
			if (response.status === 409 && isEventNotLiveProblem(problem)) {
				return {
					status: 'failed',
					httpStatus: 409,
					reason: 'drovr does not take this event type yet (409 event-not-live)',
				}
			}
			// Row 204c: a stop's answer goes through the one stop rule. A stop
			// still owed (408, 429) is a failure to retry; a directory stop's
			// cold-start landed.
			if (isStopEvent(args.event)) {
				const verdict = drovrStopVerdict(args.event, {
					httpStatus: response.status,
					problem,
				})
				if (verdict === 'landed') return { status: 'accepted' }
				if (verdict === 'pending')
					return {
						status: 'failed',
						httpStatus: response.status,
						reason: `drovr has not taken the stop yet (${response.status})`,
						...retryAfter,
					}
				return { status: 'rejected', httpStatus: response.status, problem }
			}
			return { status: 'rejected', httpStatus: response.status, problem }
		}
		return {
			status: 'failed',
			httpStatus: response.status,
			reason: `drovr answered ${response.status}`,
			...retryAfter,
		}
	} catch (error) {
		return {
			status: 'failed',
			reason: error instanceof Error ? error.message : String(error),
		}
	} finally {
		clearTimeout(timeout)
		upstream?.removeEventListener('abort', abort)
	}
}

export { isEventNotLiveProblem }

const PROBLEM_BODY_LIMIT_BYTES = 4096

/**
 * Read at most 4 KiB of a problem body and stop. A 4xx is conclusive by
 * status; the body is only evidence for the log, so a huge or stalled
 * body must never turn a final rejection into a retryable failure. Read
 * errors and aborts yield null instead of throwing.
 */
export async function boundedProblemBody(response: Response): Promise<unknown> {
	const reader = response.body?.getReader()
	if (!reader) return null
	const chunks: Uint8Array[] = []
	let received = 0
	try {
		while (received < PROBLEM_BODY_LIMIT_BYTES) {
			const { done, value } = await reader.read()
			if (done) break
			if (!value) continue
			const room = PROBLEM_BODY_LIMIT_BYTES - received
			const slice = value.byteLength > room ? value.subarray(0, room) : value
			chunks.push(slice)
			received += slice.byteLength
		}
	} catch {
		// Partial evidence is still evidence; the status already decided.
	} finally {
		try {
			await reader.cancel()
		} catch {
			// The response is finished either way.
		}
	}
	if (received === 0) return null
	const joined = new Uint8Array(received)
	let offset = 0
	for (const chunk of chunks) {
		joined.set(chunk, offset)
		offset += chunk.byteLength
	}
	const text = new TextDecoder().decode(joined)
	try {
		return JSON.parse(text) as unknown
	} catch {
		return text
	}
}
