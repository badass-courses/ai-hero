import { decideOwnerAddress, ownerAddresses } from './drovr-owner-address'
import {
	DrovrBackpressureError,
	DrovrResolveUnavailableError,
	type DrovrContactResolution,
} from './drovr-purchase-resolve'
import type { DrovrShadowEvent } from './drovr-shadow-emitter'

/**
 * Repair path for owners whose address reaches a drovr contact that never
 * heard they own the product (see drovr-owner-address).
 *
 * It asks drovr who is at each owner's CURRENT address and delivers the
 * missing purchase or included-grant fact there. A durable retry of the
 * capture could not do this. The captures did not fail: one found nobody at
 * the address because drovr had no contact there until weeks later, another
 * recorded on a contact whose account then changed address.
 *
 * A local ContactEvent is not proof that drovr took the fact. Only our mark
 * of an accepted post counts as covered, or drovr's own ownership read once
 * it is wired in. Without proof the fact is due, and drovr drops a repeat.
 * Ownership here, and who the drovr contact is linked to, are read again just
 * before each post. drovr dedupes a repeated key. A post that fails goes in
 * a retry set, so the cursor cannot leave it behind. Counts are the only
 * output.
 */

export const SWEEP_WINDOW_DAYS = 90
/** Leaves a fresh purchase to its own capture and grant runs. */
export const SWEEP_MIN_AGE_MINUTES = 60
export const SWEEP_PAGE_SIZE = 500
/** Facts posted per page, a hard cap; the next page takes the rest. */
export const SWEEP_PAGE_DELIVERIES = 60
/** One batch in flight at a time. */
export const SWEEP_RESOLVE_BATCH = 100
/** Waited before every post, so no run passes 60 facts a minute. */
export const SWEEP_POST_INTERVAL_MS = 1000
export const SWEEP_CRON_PAGES = 2
export const SWEEP_REQUESTED_PAGES = 100
/** Failed facts tried again at the start of each run. */
export const SWEEP_RETRY_DELIVERIES = 20
/** Retry entries read per run, longest-waiting first. */
export const SWEEP_RETRY_READ = 500
/** drovr is down, not one fact bad: stop the run. */
export const SWEEP_BREAK_AFTER_FAILURES = 3
/**
 * How long every run stays away after a stop; a longer Retry-After wins.
 * Longer than the 30 minutes between scheduled runs, so the next one skips.
 */
export const SWEEP_HOLD_MS = 45 * 60_000
/** The widest range one request may post. */
export const SWEEP_APPLY_MAX_DAYS = 31
export const SWEEP_MAX_HOLD_MS = 6 * 60 * 60_000

export type SweepCursor = { createdAt: string; purchaseId: string }

export type SweepFact = {
	kind: 'purchase' | 'grant'
	/** The fact's ContactEvent providerReference; the delivery mark's key. */
	reference: string
	productId: string
	ownerUserId: string
	email: string | null
	/** Contacts with a local ContactEvent for it, and its keys. Never proof. */
	recordedOn: ReadonlyMap<string, readonly string[]>
	/** Read now: same owner and address, not refunded, grant not deleted. */
	stillTrue: () => Promise<boolean>
	eventsFor: (contactId: string) => Promise<DrovrShadowEvent[]>
}

export type SweepPurchase = { cursor: SweepCursor; facts: SweepFact[] }

export type SweepCounts = {
	purchases: number
	facts: number
	/** drovr has one contact at the address: covered, other-owner or due. */
	resolved: number
	/** drovr has it on the contact at the address, by mark or by its own read. */
	covered: number
	/** drovr has nobody at the address. */
	missing: number
	conflict: number
	otherOwner: number
	/** drovr was asked and could not say: not posted. */
	unverified: number
	/** Grants left alone because AIH_ENTITLEMENT_EVENTS_ENABLED is off. */
	grantsOff: number
	/** Grants with no ContactEvent at all. */
	grantsUnrecorded: number
	/** Purchases with no ContactEvent at all. */
	purchasesUnrecorded: number
	/** Facts to deliver, by kind; the only non-zero work in a dry run. */
	duePurchases: number
	dueGrants: number
	/** Due facts with a local event on that same contact: likely repeats. */
	dueRecorded: number
	/**
	 * Due, but by the time of the post refunded, moved or deleted, or the
	 * drovr contact was linked to someone else.
	 */
	changed: number
	accepted: number
	rejected: number
	failed: number
	/** Posts tried again from the retry set; their results count above. */
	retried: number
	/** Accepted, but the mark was not written: a later pass repeats it. */
	unmarked: number
}

export const emptySweepCounts = (): SweepCounts => ({
	purchases: 0,
	facts: 0,
	resolved: 0,
	covered: 0,
	missing: 0,
	conflict: 0,
	otherOwner: 0,
	unverified: 0,
	grantsOff: 0,
	grantsUnrecorded: 0,
	purchasesUnrecorded: 0,
	duePurchases: 0,
	dueGrants: 0,
	dueRecorded: 0,
	changed: 0,
	accepted: 0,
	rejected: 0,
	failed: 0,
	retried: 0,
	unmarked: 0,
})

export const addSweepCounts = (a: SweepCounts, b: SweepCounts): SweepCounts => {
	const sum = { ...a }
	for (const key of Object.keys(sum) as (keyof SweepCounts)[])
		sum[key] += b[key]
	return sum
}

/** Contact id -> product id -> drovr's verdict. */
export type SweepOwnership = ReadonlyMap<
	string,
	ReadonlyMap<string, 'owned' | 'not-owned' | 'unknown'>
>

export type SweepRetry = { purchaseId: string; reference: string }

export type SweepPorts = {
	/** Purchases after the cursor, oldest first; only `purchaseIds` if given. */
	readPage(args: {
		after: SweepCursor | null
		since: string
		until: string
		limit: number
		purchaseIds?: readonly string[]
	}): Promise<SweepPurchase[]>
	resolve(
		emails: readonly string[],
	): Promise<ReadonlyMap<string, DrovrContactResolution>>
	contactOwners(
		contactIds: readonly string[],
	): Promise<ReadonlyMap<string, string | null>>
	/**
	 * What drovr says each contact owns, by purchase or grant. Anything it
	 * did not answer is `unknown` or absent, and is never posted. Throws when
	 * drovr is unavailable. Not wired yet: drovr is building
	 * `read_product_ownership`. Without it, an unmarked fact is due.
	 */
	readOwnership?(args: {
		contactIds: readonly string[]
		productIds: readonly string[]
	}): Promise<SweepOwnership>
	/** Throws on a transient failure; a final refusal is counted. */
	deliver(
		events: readonly DrovrShadowEvent[],
	): Promise<{ accepted: number; rejected: number }>
	/** The contacts each reference was delivered to. */
	readDelivered(
		references: readonly string[],
	): Promise<ReadonlyMap<string, ReadonlySet<string>>>
	markDelivered(reference: string, contactId: string): Promise<void>
	/** Facts whose post failed, longest-waiting first. */
	readRetries(limit: number): Promise<SweepRetry[]>
	/** Adds a failed fact, or moves one to the back of the line. */
	addRetry(retry: SweepRetry): Promise<void>
	dropRetry(retry: SweepRetry): Promise<void>
	sleep(ms: number): Promise<void>
}

/** drovr is refusing or down: this run ends and later ones wait `holdMs`. */
export type SweepStop = {
	reason: 'backpressure' | 'unavailable'
	holdMs: number
}

/** Only drovr's own failures stop a run quietly; any other error is ours. */
const stopForLookup = (error: unknown): SweepStop => {
	if (error instanceof DrovrResolveUnavailableError) return stopFor(error)
	throw error
}

const stopFor = (error: unknown): SweepStop => {
	const asked =
		error instanceof DrovrBackpressureError ? (error.retryAfterMs ?? 0) : 0
	return {
		reason:
			error instanceof DrovrBackpressureError ? 'backpressure' : 'unavailable',
		holdMs: Math.min(Math.max(asked, SWEEP_HOLD_MS), SWEEP_MAX_HOLD_MS),
	}
}

type SweepVerdict =
	| { status: 'due' | 'held'; contactId: string }
	| {
			status: 'covered' | 'missing' | 'conflict' | 'other-owner' | 'unverified'
	  }

/** Asks drovr and our marks about every fact; throws when drovr is down. */
async function judgeFacts(ports: SweepPorts, facts: readonly SweepFact[]) {
	const addresses = ownerAddresses(facts.map((fact) => fact.email))
	const answers = new Map<string, DrovrContactResolution>()
	for (let at = 0; at < addresses.length; at += SWEEP_RESOLVE_BATCH) {
		const batch = addresses.slice(at, at + SWEEP_RESOLVE_BATCH)
		for (const [email, answer] of await ports.resolve(batch))
			answers.set(email, answer)
	}
	const contactOwners = await ports.contactOwners(
		[...answers.values()].flatMap((answer) =>
			answer.status === 'resolved' ? [answer.contactId] : [],
		),
	)
	const delivered = await ports.readDelivered(
		facts.map((fact) => fact.reference),
	)
	const decide = (fact: SweepFact) => {
		const [address] = ownerAddresses([fact.email])
		return decideOwnerAddress({
			answer: address ? answers.get(address) : undefined,
			holders: delivered.get(fact.reference) ?? new Set(),
			ownerUserId: fact.ownerUserId,
			contactOwners,
		})
	}
	// Our marks could not settle these: drovr says what it holds.
	const unproven = facts.flatMap((fact) => {
		const decision = decide(fact)
		return decision.status === 'deliver'
			? [{ contactId: decision.contactId, productId: fact.productId }]
			: []
	})
	const ownership: SweepOwnership | undefined = unproven.length
		? await ports.readOwnership?.({
				contactIds: [...new Set(unproven.map((one) => one.contactId))],
				productIds: [...new Set(unproven.map((one) => one.productId))],
			})
		: undefined
	return (fact: SweepFact): SweepVerdict => {
		const decision = decide(fact)
		if (decision.status !== 'deliver') return { status: decision.status }
		const { contactId } = decision
		if (!ports.readOwnership) return { status: 'due', contactId }
		const verdict = ownership?.get(contactId)?.get(fact.productId)
		if (verdict === 'owned') return { status: 'held', contactId }
		if (verdict === 'not-owned') return { status: 'due', contactId }
		return { status: 'unverified' }
	}
}

function countVerdict(
	counts: SweepCounts,
	fact: SweepFact,
	verdict: SweepVerdict,
) {
	counts.facts += 1
	if (fact.recordedOn.size === 0) {
		if (fact.kind === 'grant') counts.grantsUnrecorded += 1
		else counts.purchasesUnrecorded += 1
	}
	if (verdict.status !== 'missing' && verdict.status !== 'conflict')
		counts.resolved += 1
	if (verdict.status === 'held') counts.covered += 1
	else if (verdict.status === 'other-owner') counts.otherOwner += 1
	else if (verdict.status !== 'due') counts[verdict.status] += 1
}

/** Best effort: an unmarked fact goes out once more and drovr drops it. */
async function mark(ports: SweepPorts, fact: SweepFact, contactId: string) {
	try {
		await ports.markDelivered(fact.reference, contactId)
		return true
	} catch {
		return false
	}
}

/**
 * One paced post. Both sides are read again after the wait, not before it.
 * Never throws: whatever goes wrong with one fact is that fact's failure.
 */
async function postFact(
	ports: SweepPorts,
	fact: SweepFact,
	contactId: string,
	counts: SweepCounts,
): Promise<
	| { status: 'accepted' | 'rejected' | 'changed' }
	| { status: 'failed'; error: unknown }
> {
	if (fact.kind === 'grant') counts.dueGrants += 1
	else counts.duePurchases += 1
	if (fact.recordedOn.has(contactId)) counts.dueRecorded += 1
	await ports.sleep(SWEEP_POST_INTERVAL_MS)
	let result: { accepted: number; rejected: number }
	try {
		const events = await fact.eventsFor(contactId)
		const [stillTrue, owners] = await Promise.all([
			fact.stillTrue(),
			ports.contactOwners([contactId]),
		])
		const linkedUser = owners.get(contactId)
		if (!stillTrue || (linkedUser && linkedUser !== fact.ownerUserId)) {
			counts.changed += 1
			return { status: 'changed' }
		}
		result = await ports.deliver(events)
	} catch (error) {
		counts.failed += 1
		return { status: 'failed', error }
	}
	counts.accepted += result.accepted
	counts.rejected += result.rejected
	if (result.accepted === 0 || result.rejected > 0)
		return { status: 'rejected' }
	if (!(await mark(ports, fact, contactId))) counts.unmarked += 1
	return { status: 'accepted' }
}

/**
 * Failed facts first, read afresh. A run with a range tries only the ones in
 * it. One that is settled leaves the set; any other goes to the back of the
 * line, so a few bad facts cannot keep the rest waiting. Only backpressure
 * stops the run here: the page after this one finds out if drovr is down.
 */
export async function retryFailedFacts(args: {
	ports: SweepPorts
	since: string
	until: string
	/** The range covers every purchase, so a fact not found in it is gone. */
	everything: boolean
	/** AIH_ENTITLEMENT_EVENTS_ENABLED: off leaves grants waiting. */
	grants: boolean
	maxDeliveries?: number
}): Promise<{ counts: SweepCounts; stop?: SweepStop }> {
	const { ports } = args
	const maxDeliveries = args.maxDeliveries ?? SWEEP_RETRY_DELIVERIES
	const counts = emptySweepCounts()
	const waiting = await ports.readRetries(SWEEP_RETRY_READ)
	if (waiting.length === 0) return { counts }
	const purchaseIds = [...new Set(waiting.map((retry) => retry.purchaseId))]
	const purchases = await ports.readPage({
		after: null,
		since: args.since,
		until: args.until,
		limit: purchaseIds.length,
		purchaseIds,
	})
	const found = new Map(
		purchases.flatMap((purchase) =>
			purchase.facts.map((fact) => [fact.reference, fact] as const),
		),
	)
	const turns: { retry: SweepRetry; fact: SweepFact }[] = []
	for (const retry of waiting) {
		const fact = found.get(retry.reference)
		if (fact?.kind === 'grant' && !args.grants) counts.grantsOff += 1
		else if (fact) turns.push({ retry, fact })
		// Refunded or deleted since: there is nothing left to say.
		else if (args.everything) await ports.dropRetry(retry)
	}
	const taken = turns.slice(0, maxDeliveries)
	if (taken.length === 0) return { counts }
	let judge: Awaited<ReturnType<typeof judgeFacts>>
	try {
		judge = await judgeFacts(
			ports,
			taken.map(({ fact }) => fact),
		)
	} catch (error) {
		return { counts, stop: stopForLookup(error) }
	}
	let failuresInARow = 0
	for (const { retry, fact } of taken) {
		const verdict = judge(fact)
		countVerdict(counts, fact, verdict)
		if (verdict.status !== 'due') {
			if (verdict.status === 'held') await mark(ports, fact, verdict.contactId)
			const settled =
				verdict.status === 'held' ||
				verdict.status === 'covered' ||
				verdict.status === 'other-owner'
			await (settled ? ports.dropRetry(retry) : ports.addRetry(retry))
			continue
		}
		counts.retried += 1
		const posted = await postFact(ports, fact, verdict.contactId, counts)
		if (posted.status === 'accepted' || posted.status === 'rejected') {
			failuresInARow = 0
			await ports.dropRetry(retry)
			continue
		}
		await ports.addRetry(retry)
		if (posted.status !== 'failed') continue
		failuresInARow += 1
		if (posted.error instanceof DrovrBackpressureError)
			return { counts, stop: stopFor(posted.error) }
		if (failuresInARow >= SWEEP_BREAK_AFTER_FAILURES) break
	}
	return { counts }
}

export async function sweepPurchaseAddressPage(args: {
	ports: SweepPorts
	after: SweepCursor | null
	since: string
	until: string
	dryRun: boolean
	/** AIH_ENTITLEMENT_EVENTS_ENABLED: off skips grants, as the live path does. */
	grants: boolean
	pageSize?: number
	maxDeliveries?: number
}): Promise<{
	counts: SweepCounts
	/** The range is done. A null `next` alone only means "from the start". */
	done: boolean
	/** The last purchase finished; the next page starts after it. */
	next: SweepCursor | null
	stop?: SweepStop
}> {
	const { ports } = args
	const pageSize = args.pageSize ?? SWEEP_PAGE_SIZE
	const maxDeliveries = args.maxDeliveries ?? SWEEP_PAGE_DELIVERIES
	const counts = emptySweepCounts()
	let next: SweepCursor | null = args.after
	const read = await ports.readPage({
		after: args.after,
		since: args.since,
		until: args.until,
		limit: pageSize,
	})
	const page = args.grants
		? read
		: read.map((purchase) => {
				const facts = purchase.facts.filter((fact) => fact.kind !== 'grant')
				counts.grantsOff += purchase.facts.length - facts.length
				return { ...purchase, facts }
			})
	let judge: Awaited<ReturnType<typeof judgeFacts>>
	try {
		judge = await judgeFacts(
			ports,
			page.flatMap((purchase) => purchase.facts),
		)
	} catch (error) {
		return { counts, done: false, next, stop: stopForLookup(error) }
	}

	let attempts = 0
	let failuresInARow = 0
	for (const purchase of page) {
		const verdicts = purchase.facts.map((fact) => ({
			fact,
			verdict: judge(fact),
		}))
		const due = verdicts.filter(({ verdict }) => verdict.status === 'due')
		// A purchase that does not fit goes whole to the next page, unless it
		// alone is over the cap; then its marked facts are skipped there.
		if (!args.dryRun && attempts > 0 && attempts + due.length > maxDeliveries)
			return { counts, done: false, next }
		counts.purchases += 1
		for (const { fact, verdict } of verdicts) {
			countVerdict(counts, fact, verdict)
			if (!args.dryRun && verdict.status === 'held')
				await mark(ports, fact, verdict.contactId)
		}
		for (const { fact, verdict } of due) {
			if (verdict.status !== 'due') continue
			const { contactId } = verdict
			if (args.dryRun) {
				if (fact.kind === 'grant') counts.dueGrants += 1
				else counts.duePurchases += 1
				if (fact.recordedOn.has(contactId)) counts.dueRecorded += 1
				continue
			}
			if (attempts >= maxDeliveries) return { counts, done: false, next }
			attempts += 1
			const posted = await postFact(ports, fact, contactId, counts)
			const retry = {
				purchaseId: purchase.cursor.purchaseId,
				reference: fact.reference,
			}
			if (posted.status !== 'failed') {
				failuresInARow = 0
				continue
			}
			failuresInARow += 1
			// Throws if it cannot be written: the cursor must not pass a fact
			// nobody will come back to.
			await ports.addRetry(retry)
			// The next run starts at this purchase; its marked facts are skipped.
			if (
				posted.error instanceof DrovrBackpressureError ||
				failuresInARow >= SWEEP_BREAK_AFTER_FAILURES
			)
				return { counts, done: false, next, stop: stopFor(posted.error) }
		}
		next = purchase.cursor
	}
	return { counts, done: page.length < pageSize, next }
}

/** Stored as `<createdAt ISO>|<purchase id>`; '' starts a new pass. */
export const encodeSweepCursor = (cursor: SweepCursor | null): string =>
	cursor ? `${cursor.createdAt}|${cursor.purchaseId}` : ''

/** An unreadable cursor starts a new pass: a repeat is harmless. */
export function decodeSweepCursor(
	stored: string | null | undefined,
): SweepCursor | null {
	const at = stored?.indexOf('|') ?? -1
	if (!stored || at < 1) return null
	const createdAt = stored.slice(0, at)
	const purchaseId = stored.slice(at + 1)
	return purchaseId && Number.isFinite(Date.parse(createdAt))
		? { createdAt, purchaseId }
		: null
}

export type SweepMode = 'send' | 'dry-run' | 'off'

/**
 * AIH_PURCHASE_ADDRESS_SWEEP is the schedule's own switch: only `send` posts,
 * anything else counts. `off` stops the schedule and requests alike.
 */
export function sweepModeOf(value: string | undefined): SweepMode {
	const mode = value?.trim().toLowerCase()
	return mode === 'off' || mode === 'send' ? mode : 'dry-run'
}

export type SweepRequest = { apply?: boolean; since?: string; until?: string }

type SweepRefusal =
	| 'apply-needs-a-range'
	| 'bad-range'
	| 'apply-range-over-31-days'

export const SWEEP_REFUSALS: Record<SweepRefusal, string> = {
	'apply-needs-a-range': 'apply: true needs both since and until.',
	'bad-range': 'since and until must be dates, with since first.',
	'apply-range-over-31-days': `apply: true covers at most ${SWEEP_APPLY_MAX_DAYS} days per request. Send one request per range.`,
}

/**
 * A request posts by its own `apply`, whatever the schedule does, but only
 * with both ends of its range given, and at most 31 days between them. A
 * request that only counts may cover any range.
 */
export function readSweepRequest(
	request: SweepRequest,
	now: number,
):
	| { ok: true; dryRun: boolean; since: string; until: string }
	| { ok: false; reason: SweepRefusal } {
	const apply = request.apply === true
	if (apply && (!request.since || !request.until))
		return { ok: false, reason: 'apply-needs-a-range' }
	const since = request.since
		? Date.parse(request.since)
		: now - SWEEP_WINDOW_DAYS * 86_400_000
	const until = request.until
		? Date.parse(request.until)
		: now - SWEEP_MIN_AGE_MINUTES * 60_000
	// NaN fails this too.
	if (!(since < until)) return { ok: false, reason: 'bad-range' }
	if (apply && until - since > SWEEP_APPLY_MAX_DAYS * 86_400_000)
		return { ok: false, reason: 'apply-range-over-31-days' }
	return {
		ok: true,
		dryRun: !apply,
		since: new Date(since).toISOString(),
		until: new Date(until).toISOString(),
	}
}
