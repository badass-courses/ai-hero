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
 * - `kit-only`: only contacts with a Kit identity (the September Kit
 *   import, double opt-in there).
 * - `purchase`: any contact with an unrevoked buyer fact, recorded with
 *   consent reason `purchase`. Only for a ruling that a purchase is consent.
 *
 * Dry run unless `allowWrite`. A write must name the reviewed plan: the
 * input file's sha256 and the exact planned count. Before any mutation a
 * full dry pass must show every input planned (or already initialized by
 * this ruling, so a rerun resumes) and that count. During the write, any
 * drift (a new stop, a new state, a concurrent writer) fails the run
 * without writing or syncing that contact. Sync must be on, and the run
 * stops at the first sync that is not requested. Every failure carries the
 * counts and decisions so far, so the operator has a partial receipt.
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
	/** Atomic on ContactState_contactId_uq: returns the winner's state. */
	insertContactStateIfAbsent(
		state: ContactState,
	): Promise<ContactState> | ContactState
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

const OWN_EARLIER_WRITE = 'initialized-by-this-ruling'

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

type Receipt = {
	counts: Record<string, number>
	decisions: StateInitDecision[]
}

/** The run stopped; `receipt` holds what happened up to the stop. */
export class StateInitStopped extends Error {
	constructor(
		readonly kind: 'guard' | 'drift' | 'sync',
		message: string,
		readonly receipt: Receipt,
	) {
		super(message)
	}
}

export async function initContactStatesFromIds(args: {
	repository: StateInitRepository
	contactIds: readonly string[]
	consent: StateInitConsent
	ruling: string
	allowWrite: boolean
	/** Required with allowWrite: the reviewed plan. */
	expect?: { planned: number; inputSha256: string }
	/** sha256 of the input file bytes. */
	inputSha256: string
	now: string
	syncEnabled: boolean
	kitIdentityFor: (contactId: string) => Promise<ContactKitIdentity>
	hasBuyerFact: (contactId: string) => Promise<boolean>
	requestSync: (
		request: DrovrContactProfileSyncRequested['data'],
		options: { eventId: string },
	) => Promise<'requested' | 'off' | 'failed'>
}): Promise<
	Receipt & {
		mode: 'dry-run' | 'allow-write'
		consent: StateInitConsent
		inputSha256: string
	}
> {
	if (!/^[A-Za-z0-9_-]{4,64}$/.test(args.ruling))
		throw new Error('a ruling id (letters, digits, - or _) is required')
	const lastEventId = stateInitEventId(args.ruling, args.consent)
	const contactIds = [...new Set(args.contactIds)]

	const decide = async (contactId: string): Promise<StateInitDecision> => {
		const contact = await args.repository.findContactById(contactId)
		if (!contact) return { status: 'refused', contactId, reason: 'contact-missing' }
		const existing = await args.repository.findCurrentContactState(contactId)
		if (existing) {
			if (existing.lastEventId === lastEventId)
				return { status: 'skipped', contactId, reason: OWN_EARLIER_WRITE }
			return {
				status: 'skipped',
				contactId,
				reason:
					existing.lifecycle === 'human-review'
						? 'human-review'
						: 'contact-state-exists',
			}
		}
		if (contact.lifecycle === 'human-review')
			return { status: 'refused', contactId, reason: 'human-review' }
		const kit = await args.kitIdentityFor(contactId)
		const standing = await readContactSendStanding({
			repository: args.repository,
			contactId,
			identityConflict: kit.identityConflict,
		})
		const refusal = standing?.reasons.find((reason) =>
			REFUSING_REASONS.has(reason),
		)
		if (!standing || refusal)
			return { status: 'refused', contactId, reason: refusal ?? 'contact-missing' }
		if (args.consent === 'kit-only' && !kit.kitSubscriberId)
			return { status: 'refused', contactId, reason: 'no-kit-consent' }
		if (args.consent === 'purchase' && !(await args.hasBuyerFact(contactId)))
			return { status: 'refused', contactId, reason: 'no-buyer-fact' }
		return { status: 'planned', contactId }
	}

	const tally = (decisions: StateInitDecision[]) => {
		const counts: Record<string, number> = {}
		for (const d of decisions) {
			const key = 'reason' in d ? `${d.status}:${d.reason}` : d.status
			counts[key] = (counts[key] ?? 0) + 1
		}
		return counts
	}

	// Pass 1, always: the plan, with no mutation.
	const plan: StateInitDecision[] = []
	for (const contactId of contactIds) plan.push(await decide(contactId))
	const result = (decisions: StateInitDecision[]) => ({
		mode: (args.allowWrite ? 'allow-write' : 'dry-run') as
			| 'dry-run'
			| 'allow-write',
		consent: args.consent,
		inputSha256: args.inputSha256,
		counts: tally(decisions),
		decisions,
	})
	if (!args.allowWrite) return result(plan)

	// Guard, before any mutation.
	const guard = (message: string) => {
		throw new StateInitStopped('guard', message, {
			counts: tally(plan),
			decisions: plan,
		})
	}
	if (!args.expect)
		guard('--allow-write needs --expect-planned and --input-sha256')
	if (!args.syncEnabled) guard('profile sync is off; no state without its sync')
	if (args.expect!.inputSha256.toLowerCase() !== args.inputSha256.toLowerCase())
		guard('the input file is not the reviewed file (sha256 differs)')
	const off = plan.filter(
		(d) =>
			d.status !== 'planned' &&
			!(d.status === 'skipped' && d.reason === OWN_EARLIER_WRITE),
	)
	if (off.length)
		guard(
			`${off.length} input contact(s) are not planned; remove them and re-review`,
		)
	if (plan.length !== args.expect!.planned)
		guard(
			`planned ${plan.length}, reviewed ${args.expect!.planned}; re-review the plan`,
		)

	// Pass 2: write, re-deciding each contact at write time.
	const done: StateInitDecision[] = []
	const stop = (kind: 'drift' | 'sync', message: string) => {
		throw new StateInitStopped(kind, message, {
			counts: tally(done),
			decisions: done,
		})
	}
	const sync = async (contactId: string) => {
		const answer = await args.requestSync(
			{ contactId, reason: 'state-initialized' },
			{ eventId: `${lastEventId}:${contactId}` },
		)
		if (answer !== 'requested') {
			// The state is written; the receipt names it so a rerun resyncs it.
			done.push({ status: 'refused', contactId, reason: `written-sync-${answer}` })
			stop('sync', `profile sync was ${answer} for a written state; rerun to resync`)
		}
	}
	for (const contactId of contactIds) {
		const now = await decide(contactId)
		if (now.status === 'skipped' && now.reason === OWN_EARLIER_WRITE) {
			// Our own earlier write: re-request its sync (same event id).
			await sync(contactId)
			done.push({ status: 'resynced', contactId })
			continue
		}
		if (now.status !== 'planned') {
			done.push(now)
			const why = 'reason' in now ? `${now.status}:${now.reason}` : now.status
			stop('drift', `a planned contact drifted to ${why}`)
		}
		const state = buildInitializedState({
			id: args.repository.newId('contact_state'),
			contactId,
			ruling: args.ruling,
			consent: args.consent,
			now: args.now,
		})
		const winner = await args.repository.insertContactStateIfAbsent(state)
		if (winner.id !== state.id || winner.lastEventId !== lastEventId) {
			// Another writer won between the check and the insert: theirs stands.
			done.push({ status: 'skipped', contactId, reason: 'concurrent-state' })
			stop('drift', 'a concurrent writer created this contact state first')
		}
		await sync(contactId)
		done.push({ status: 'created', contactId })
	}
	return result(done)
}
