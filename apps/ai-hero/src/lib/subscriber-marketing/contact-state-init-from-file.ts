import type { ContactKitIdentity } from './drovr-contact-profile-sync'
import type { DrovrPersonalizeRepository } from './drovr-personalize'
import { readContactSendStanding } from './drovr-personalize'
import type { DrovrContactProfileSyncRequested } from '@/inngest/events/drovr'
import { CONTACT_STATE_SCHEMA_VERSION, type ContactState } from './types'

/**
 * One-off ContactState initialization for an operator-supplied id file: the
 * buyers #668 births without state, so their drovr profile is held. It is
 * the stale-state dry run's apply (Switchboard 3n3qidvgjksdl), not a value
 * path entry: the state says `customer`, carries the consent reason it was
 * initialized under, and never the Gate D value-path rationale.
 *
 * - `kit-only`: only contacts with exactly one Kit identity (the September
 *   Kit import, double opt-in there).
 * - `purchase`: any contact with an unrevoked buyer fact, recorded with
 *   consent reason `purchase`. Only for a ruling that a purchase is consent.
 *
 * Dry run unless `allowWrite`. A write refuses to start while profile sync
 * is off, and stops at the first sync that is not requested: a state whose
 * sync is lost leaves drovr holding a stale profile no reconcile repairs.
 */
export type StateInitConsent = 'kit-only' | 'purchase'

export const STATE_INIT_CONSENTS: readonly StateInitConsent[] = [
	'kit-only',
	'purchase',
]

export type StateInitDecision =
	| { status: 'planned' | 'created' | 'resynced'; contactId: string }
	| { status: 'skipped' | 'refused'; contactId: string; reason: string }

export type StateInitRepository = DrovrPersonalizeRepository & {
	upsertContactState(state: ContactState): Promise<ContactState> | ContactState
	newId(kind: string): string
}

/** Any of these on the contact's standing refuses it. */
const REFUSING_REASONS = new Set([
	'unsubscribed',
	'bounced',
	'complained',
	'suppressed',
	'identity-conflict',
	'contact-email-missing',
	'support-intent',
	'team-sales-intent',
])

export function stateInitEventId(ruling: string, consent: StateInitConsent) {
	return `stale-state-init:${ruling}:${consent}`
}

export function buildInitializedState(args: {
	id: string
	contactId: string
	ruling: string
	consent: StateInitConsent
	now: string
}): ContactState {
	return {
		id: args.id,
		contactId: args.contactId,
		lifecycle: 'customer',
		primaryBucket: 'unclear',
		allBuckets: ['unclear'],
		whySignals: [],
		whoSignals: ['unclear'],
		confidence: 1,
		rationale: [
			args.consent === 'kit-only'
				? `Initialized for a Kit-consented buyer (stale-state ruling ${args.ruling}).`
				: `Initialized for a buyer with consent reason purchase (stale-state ruling ${args.ruling}).`,
		],
		reviewSignals: [],
		humanReview: false,
		optInAttribution: null,
		lastEventId: stateInitEventId(args.ruling, args.consent),
		schemaVersion: CONTACT_STATE_SCHEMA_VERSION,
		updatedAt: args.now,
	}
}

export class StateInitSyncError extends Error {
	constructor(
		readonly result: string,
		readonly counts: Record<string, number>,
	) {
		super(
			`profile sync was ${result}; stopped so no state is written without its sync`,
		)
	}
}

export async function initContactStatesFromIds(args: {
	repository: StateInitRepository
	contactIds: readonly string[]
	consent: StateInitConsent
	ruling: string
	allowWrite: boolean
	now: string
	syncEnabled: boolean
	kitIdentityFor: (contactId: string) => Promise<ContactKitIdentity>
	hasBuyerFact: (contactId: string) => Promise<boolean>
	requestSync: (
		request: DrovrContactProfileSyncRequested['data'],
		options: { eventId: string },
	) => Promise<'requested' | 'off' | 'failed'>
}): Promise<{
	mode: 'dry-run' | 'allow-write'
	consent: StateInitConsent
	counts: Record<string, number>
	decisions: StateInitDecision[]
}> {
	if (!/^[A-Za-z0-9_-]{4,64}$/.test(args.ruling))
		throw new Error('a ruling id (letters, digits, - or _) is required')
	if (args.allowWrite && !args.syncEnabled)
		throw new StateInitSyncError('off', {})
	const lastEventId = stateInitEventId(args.ruling, args.consent)
	const decisions: StateInitDecision[] = []
	const counts: Record<string, number> = {}
	const record = (decision: StateInitDecision) => {
		decisions.push(decision)
		const key =
			'reason' in decision
				? `${decision.status}:${decision.reason}`
				: decision.status
		counts[key] = (counts[key] ?? 0) + 1
	}
	const sync = async (contactId: string) => {
		const result = await args.requestSync(
			{ contactId, reason: 'state-initialized' },
			{ eventId: `${lastEventId}:${contactId}` },
		)
		if (result !== 'requested') throw new StateInitSyncError(result, counts)
	}

	for (const contactId of [...new Set(args.contactIds)]) {
		const contact = await args.repository.findContactById(contactId)
		if (!contact) {
			record({ status: 'refused', contactId, reason: 'contact-missing' })
			continue
		}
		const existing = await args.repository.findCurrentContactState(contactId)
		if (existing) {
			// Our own earlier write: a re-run re-requests its sync (same event
			// id, deduplicated), so a sync lost mid-run is repaired here.
			if (existing.lastEventId === lastEventId) {
				if (args.allowWrite) {
					await sync(contactId)
					record({ status: 'resynced', contactId })
				} else {
					record({
						status: 'skipped',
						contactId,
						reason: 'initialized-by-this-ruling',
					})
				}
				continue
			}
			record({
				status: 'skipped',
				contactId,
				reason:
					existing.lifecycle === 'human-review'
						? 'human-review'
						: 'contact-state-exists',
			})
			continue
		}
		if (contact.lifecycle === 'human-review') {
			record({ status: 'refused', contactId, reason: 'human-review' })
			continue
		}
		const kit = await args.kitIdentityFor(contactId)
		const standing = await readContactSendStanding({
			repository: args.repository,
			contactId,
			identityConflict: kit.identityConflict,
		})
		const refusal = standing?.reasons.find((reason) =>
			REFUSING_REASONS.has(reason),
		)
		if (!standing || refusal) {
			record({
				status: 'refused',
				contactId,
				reason: refusal ?? 'contact-missing',
			})
			continue
		}
		if (args.consent === 'kit-only' && !kit.kitSubscriberId) {
			record({ status: 'refused', contactId, reason: 'no-kit-consent' })
			continue
		}
		if (
			args.consent === 'purchase' &&
			!(await args.hasBuyerFact(contactId))
		) {
			record({ status: 'refused', contactId, reason: 'no-buyer-fact' })
			continue
		}
		if (!args.allowWrite) {
			record({ status: 'planned', contactId })
			continue
		}
		await args.repository.upsertContactState(
			buildInitializedState({
				id: args.repository.newId('contact_state'),
				contactId,
				ruling: args.ruling,
				consent: args.consent,
				now: args.now,
			}),
		)
		// The state is not a ContactEvent the reconcile scans: ask for the sync.
		await sync(contactId)
		record({ status: 'created', contactId })
	}
	return {
		mode: args.allowWrite ? 'allow-write' : 'dry-run',
		consent: args.consent,
		counts,
		decisions,
	}
}
