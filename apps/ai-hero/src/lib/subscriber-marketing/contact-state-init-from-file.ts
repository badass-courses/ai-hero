import type { ContactKitIdentity } from './drovr-contact-profile-sync'
import type { DrovrPersonalizeRepository } from './drovr-personalize'
import { readContactSendStanding } from './drovr-personalize'
import type { DrovrContactProfileSyncRequested } from '@/inngest/events/drovr'
import {
	consentStillBound,
	isConsentSchemaMissing,
	type ConsentSchemaMissing,
	type ContactPurchaseConsent,
	type PurchaseEvidence,
	type PurchaseEvidenceRefusal,
} from './contact-consent'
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
 * - `purchase` (ruling 3n3ql6tzzof5s): only a verified purchase or seat
 *   claim bound to the contact's user and address. The state and a consent
 *   row (basis `purchase`, product, purchase id, original time) are written
 *   in one transaction, insert-if-absent, then read back as one pair; the
 *   profile push carries the basis. Writing needs the proved drovr receiver
 *   (a reviewed code constant) and the deployed consent table: until then
 *   the purchase basis never releases a hold.
 *
 * Dry run unless `allowWrite`. A write must name the reviewed plan: the
 * input file's sha256 and the exact planned count. Before any mutation a
 * full dry pass must show every input planned (or already initialized by
 * this ruling, so a rerun resumes) and that count. During the write, any
 * drift (a new stop, a new state, a concurrent writer, a read-back that
 * does not match) fails the run without syncing that contact. Sync must be
 * on, and the run stops at the first sync that is not requested. Every
 * failure carries the counts and decisions so far: a partial receipt.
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

/** What purchase mode needs; absent, it can plan but never write. */
export type PurchaseConsentStore = {
	evidenceFor(
		contactId: string,
	): Promise<PurchaseEvidence | { refusal: PurchaseEvidenceRefusal }>
	/** Is the consent table deployed? */
	schemaReady(): Promise<true | ConsentSchemaMissing>
	/** One transaction: the state and its consent row, both insert-if-absent. */
	insertStateWithConsentIfAbsent(
		state: ContactState,
		consent: ContactPurchaseConsent,
	): Promise<{ inserted: boolean } | ConsentSchemaMissing>
	/** The state and its consent row as one consistent read. */
	readPair(contactId: string): Promise<
		| {
				state?: { id: string; lastEventId: string | null }
				consent?: ContactPurchaseConsent
		  }
		| ConsentSchemaMissing
	>
	/** drovr persists and reads back the purchase basis (reviewed code constant). */
	receiverProved: boolean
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
				: `Initialized for a verified buyer, consent basis purchase recorded in ContactConsent (stale-state ruling ${args.ruling}).`,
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
		readonly kind: 'guard' | 'drift' | 'readback' | 'sync',
		message: string,
		readonly receipt: Receipt,
		/** A machine-readable cause, e.g. `consent-schema-missing`. */
		readonly reason?: string,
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
	/** Required for purchase mode. */
	purchase?: PurchaseConsentStore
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
	const purchaseMode = args.consent === 'purchase'

	type Decided = { decision: StateInitDecision; evidence?: PurchaseEvidence }
	const decide = async (contactId: string): Promise<Decided> => {
		const refused = (reason: string): Decided => ({
			decision: { status: 'refused', contactId, reason },
		})
		const contact = await args.repository.findContactById(contactId)
		if (!contact) return refused('contact-missing')
		const existing = await args.repository.findCurrentContactState(contactId)
		// Our own earlier write is re-checked like a new one (standing, then
		// consent); only one that still holds is resumed.
		const ours = existing?.lastEventId === lastEventId
		if (existing && !ours) {
			const reason =
				existing.lifecycle === 'human-review'
					? 'human-review'
					: 'contact-state-exists'
			return { decision: { status: 'skipped', contactId, reason } }
		}
		const ready: StateInitDecision = ours
			? { status: 'skipped', contactId, reason: OWN_EARLIER_WRITE }
			: { status: 'planned', contactId }
		if (contact.lifecycle === 'human-review') return refused('human-review')
		const kit = await args.kitIdentityFor(contactId)
		const standing = await readContactSendStanding({
			repository: args.repository,
			contactId,
			identityConflict: kit.identityConflict,
		})
		const refusal = standing?.reasons.find((reason) =>
			REFUSING_REASONS.has(reason),
		)
		if (!standing || refusal) return refused(refusal ?? 'contact-missing')
		if (!purchaseMode) {
			if (!kit.kitSubscriberId) return refused('no-kit-consent')
			return { decision: ready }
		}
		if (!args.purchase) return refused('purchase-store-missing')
		const evidence = await args.purchase.evidenceFor(contactId)
		if ('refusal' in evidence) return refused(evidence.refusal)
		if (ours) {
			// Resume: the recorded purchase must still be the valid, bound proof.
			const pair = await args.purchase.readPair(contactId)
			if (isConsentSchemaMissing(pair)) return refused(pair.refusal)
			const recorded = pair.consent
			if (!recorded || recorded.stateEventId !== lastEventId)
				return refused('consent-record-missing')
			if (!consentStillBound(recorded, contact))
				return refused('consent-identity-changed')
			if (recorded.purchaseId !== evidence.purchaseId)
				return refused('consent-evidence-changed')
		}
		return { decision: ready, evidence }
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
	for (const contactId of contactIds)
		plan.push((await decide(contactId)).decision)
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
	const guard = (message: string): never => {
		throw new StateInitStopped('guard', message, {
			counts: tally(plan),
			decisions: plan,
		})
	}
	const expected =
		args.expect ?? guard('--allow-write needs --expect-planned and --input-sha256')
	if (!args.syncEnabled) guard('profile sync is off; no state without its sync')
	if (purchaseMode && !args.purchase?.receiverProved)
		guard(
			'purchase mode writes only after the drovr receiver persists and reads back the purchase basis',
		)
	if (purchaseMode) {
		const schema = await args.purchase!.schemaReady()
		if (schema !== true)
			throw new StateInitStopped(
				'guard',
				'the AI_ContactConsent table is not deployed; apply its DR first',
				{ counts: tally(plan), decisions: plan },
				schema.refusal,
			)
	}
	if (expected.inputSha256.toLowerCase() !== args.inputSha256.toLowerCase())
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
	if (plan.length !== expected.planned)
		guard(
			`planned ${plan.length}, reviewed ${expected.planned}; re-review the plan`,
		)

	// Pass 2: write, re-deciding each contact at write time.
	const done: StateInitDecision[] = []
	const stop = (
		kind: 'guard' | 'drift' | 'readback' | 'sync',
		decision: StateInitDecision,
		message: string,
	): never => {
		done.push(decision)
		throw new StateInitStopped(
			kind,
			message,
			{ counts: tally(done), decisions: done },
			'reason' in decision ? decision.reason : undefined,
		)
	}
	const sync = async (contactId: string) => {
		const answer = await args.requestSync(
			{ contactId, reason: 'state-initialized' },
			{ eventId: `${lastEventId}:${contactId}` },
		)
		if (answer !== 'requested')
			stop(
				'sync',
				{ status: 'refused', contactId, reason: `written-sync-${answer}` },
				`profile sync was ${answer} for a written state; rerun to resync`,
			)
	}
	/** Both rows are ours and match, read as one pair, or the contact is not synced. */
	const readBack = async (
		contactId: string,
		expect?: { stateId: string; purchaseId?: string },
	) => {
		const fail = (reason: string): never =>
			stop(
				'readback',
				{ status: 'refused', contactId, reason },
				'the written rows did not read back as written; nothing synced for this contact',
			)
		if (!purchaseMode) {
			const state = await args.repository.findCurrentContactState(contactId)
			if (
				state?.lastEventId !== lastEventId ||
				(expect && state.id !== expect.stateId)
			)
				fail('readback-state-mismatch')
			return
		}
		const pair = await args.purchase!.readPair(contactId)
		if (isConsentSchemaMissing(pair)) return fail(pair.refusal)
		if (
			pair.state?.lastEventId !== lastEventId ||
			(expect && pair.state.id !== expect.stateId)
		)
			fail('readback-state-mismatch')
		const consent = pair.consent
		if (
			!consent ||
			consent.stateEventId !== lastEventId ||
			consent.basis !== 'purchase' ||
			(expect?.purchaseId !== undefined &&
				consent.purchaseId !== expect.purchaseId)
		)
			return fail('consent-record-missing')
		const contact = await args.repository.findContactById(contactId)
		if (!contact || !consentStillBound(consent, contact))
			fail('consent-identity-changed')
	}

	for (const contactId of contactIds) {
		const { decision, evidence } = await decide(contactId)
		if (decision.status === 'skipped' && decision.reason === OWN_EARLIER_WRITE) {
			// Our own earlier write: verify it, then re-request its sync (same event id).
			await readBack(contactId)
			await sync(contactId)
			done.push({ status: 'resynced', contactId })
			continue
		}
		if (decision.status !== 'planned') {
			const why = 'reason' in decision ? `${decision.status}:${decision.reason}` : decision.status
			stop('drift', decision, `a planned contact drifted to ${why}`)
		}
		const state = buildInitializedState({
			id: args.repository.newId('contact_state'),
			contactId,
			ruling: args.ruling,
			consent: args.consent,
			now: args.now,
		})
		const lost = () =>
			stop(
				'drift',
				{ status: 'skipped', contactId, reason: 'concurrent-state' },
				'a concurrent writer created this contact state first',
			)
		if (purchaseMode) {
			const consent: ContactPurchaseConsent = {
				...evidence!,
				id: args.repository.newId('contact_consent'),
				contactId,
				basis: 'purchase',
				stateEventId: lastEventId,
				recordedAt: args.now,
			}
			const written = await args.purchase!.insertStateWithConsentIfAbsent(
				state,
				consent,
			)
			if (isConsentSchemaMissing(written))
				stop(
					'guard',
					{ status: 'refused', contactId, reason: written.refusal },
					'the AI_ContactConsent table is not deployed; apply its DR first',
				)
			else if (!written.inserted) lost()
			await readBack(contactId, {
				stateId: state.id,
				purchaseId: consent.purchaseId,
			})
		} else {
			const winner = await args.repository.insertContactStateIfAbsent(state)
			if (winner.id !== state.id || winner.lastEventId !== lastEventId) lost()
			await readBack(contactId, { stateId: state.id })
		}
		await sync(contactId)
		done.push({ status: 'created', contactId })
	}
	return result(done)
}
