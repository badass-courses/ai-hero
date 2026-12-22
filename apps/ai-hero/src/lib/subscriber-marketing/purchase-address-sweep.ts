import { decideOwnerAddress, ownerAddresses } from './drovr-owner-address'
import type { DrovrContactResolution } from './drovr-purchase-resolve'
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
 * Idempotent: drovr dedupes a repeated key, and a delivered fact is marked so
 * later passes skip it. Losing the marks costs a repeat, never a wrong fact.
 * Counts are the only output.
 */

export const SWEEP_WINDOW_DAYS = 90
/** Leaves a fresh purchase to its own capture and grant runs. */
export const SWEEP_MIN_AGE_MINUTES = 60
export const SWEEP_PAGE_SIZE = 500
/** Deliveries and grant recordings per page; the next page takes the rest. */
export const SWEEP_PAGE_DELIVERIES = 100
export const SWEEP_CRON_PAGES = 2
export const SWEEP_REQUESTED_PAGES = 100
/** drovr is down, not one fact bad: stop and let the step retry. */
export const SWEEP_BREAK_AFTER_FAILURES = 3

export type SweepCursor = { createdAt: string; purchaseId: string }

export type SweepFact = {
	kind: 'purchase' | 'grant'
	/** The fact's ContactEvent providerReference; the delivery mark's key. */
	reference: string
	ownerUserId: string
	email: string | null
	/** Contacts with a ContactEvent for this fact. */
	holders: ReadonlySet<string>
	eventsFor: (contactId: string) => Promise<DrovrShadowEvent[]>
}

export type SweepPurchase = { cursor: SweepCursor; facts: SweepFact[] }

export type SweepCounts = {
	purchases: number
	facts: number
	/** The contact at the address already has it. */
	covered: number
	/** drovr has nobody at the address. */
	missing: number
	conflict: number
	otherOwner: number
	/** Grants with no ContactEvent at all. */
	grantsUnrecorded: number
	/** Purchases with no ContactEvent at all. */
	purchasesUnrecorded: number
	/** Facts to deliver, by kind; the only non-zero work in a dry run. */
	duePurchases: number
	dueGrants: number
	accepted: number
	rejected: number
	failed: number
}

export const emptySweepCounts = (): SweepCounts => ({
	purchases: 0,
	facts: 0,
	covered: 0,
	missing: 0,
	conflict: 0,
	otherOwner: 0,
	grantsUnrecorded: 0,
	purchasesUnrecorded: 0,
	duePurchases: 0,
	dueGrants: 0,
	accepted: 0,
	rejected: 0,
	failed: 0,
})

export const addSweepCounts = (a: SweepCounts, b: SweepCounts): SweepCounts => {
	const sum = { ...a }
	for (const key of Object.keys(sum) as (keyof SweepCounts)[]) sum[key] += b[key]
	return sum
}

export type SweepPorts = {
	/** Purchases after the cursor, oldest first. */
	readPage(args: {
		after: SweepCursor | null
		since: string
		until: string
		limit: number
	}): Promise<SweepPurchase[]>
	resolve(
		emails: readonly string[],
	): Promise<ReadonlyMap<string, DrovrContactResolution>>
	contactOwners(
		contactIds: readonly string[],
	): Promise<ReadonlyMap<string, string | null>>
	/** Throws on a transient failure; a final refusal is counted. */
	deliver(
		events: readonly DrovrShadowEvent[],
	): Promise<{ accepted: number; rejected: number }>
	/** The contact an earlier pass last delivered each reference to. */
	readDelivered(
		references: readonly string[],
	): Promise<ReadonlyMap<string, string>>
	markDelivered(reference: string, contactId: string): Promise<void>
}

export async function sweepPurchaseAddressPage(args: {
	ports: SweepPorts
	after: SweepCursor | null
	since: string
	until: string
	dryRun: boolean
	pageSize?: number
	maxDeliveries?: number
}): Promise<{ counts: SweepCounts; next: SweepCursor | null }> {
	const { ports } = args
	const pageSize = args.pageSize ?? SWEEP_PAGE_SIZE
	const maxDeliveries = args.maxDeliveries ?? SWEEP_PAGE_DELIVERIES
	const counts = emptySweepCounts()
	const page = await ports.readPage({
		after: args.after,
		since: args.since,
		until: args.until,
		limit: pageSize,
	})
	const addresses = ownerAddresses(
		page.flatMap((purchase) => purchase.facts.map((fact) => fact.email)),
	)
	const answers = addresses.length
		? await ports.resolve(addresses)
		: new Map<string, DrovrContactResolution>()
	const contactOwners = await ports.contactOwners(
		[...answers.values()].flatMap((answer) =>
			answer.status === 'resolved' ? [answer.contactId] : [],
		),
	)
	const delivered = await ports.readDelivered(
		page.flatMap((purchase) => purchase.facts.map((fact) => fact.reference)),
	)
	let attempts = 0
	let failuresInARow = 0
	let next: SweepCursor | null = args.after
	for (const purchase of page) {
		// Whole purchases only, so the cursor never splits one.
		if (!args.dryRun && attempts >= maxDeliveries) return { counts, next }
		counts.purchases += 1
		for (const fact of purchase.facts) {
			counts.facts += 1
			if (fact.holders.size === 0) {
				if (fact.kind === 'grant') counts.grantsUnrecorded += 1
				else counts.purchasesUnrecorded += 1
			}
			const [address] = ownerAddresses([fact.email])
			const deliveredTo = delivered.get(fact.reference)
			const decision = decideOwnerAddress({
				answer: address ? answers.get(address) : undefined,
				holders: deliveredTo
					? new Set([...fact.holders, deliveredTo])
					: fact.holders,
				ownerUserId: fact.ownerUserId,
				contactOwners,
			})
			if (decision.status === 'other-owner') counts.otherOwner += 1
			else if (decision.status !== 'deliver') counts[decision.status] += 1
			if (decision.status !== 'deliver') continue
			if (fact.kind === 'grant') counts.dueGrants += 1
			else counts.duePurchases += 1
			if (args.dryRun) continue
			attempts += 1
			let result: { accepted: number; rejected: number }
			try {
				result = await ports.deliver(await fact.eventsFor(decision.contactId))
				failuresInARow = 0
			} catch (error) {
				counts.failed += 1
				failuresInARow += 1
				// Marked facts are skipped when the step retries this page.
				if (failuresInARow >= SWEEP_BREAK_AFTER_FAILURES) throw error
				continue
			}
			counts.accepted += result.accepted
			counts.rejected += result.rejected
			if (result.accepted > 0 && result.rejected === 0)
				await ports.markDelivered(fact.reference, decision.contactId)
		}
		next = purchase.cursor
	}
	return { counts, next: page.length < pageSize ? null : next }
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

export type SweepMode = 'apply' | 'dry-run' | 'off'

/** AIH_PURCHASE_ADDRESS_SWEEP: `off`, `dry-run`, anything else applies. */
export function sweepModeOf(value: string | undefined): SweepMode {
	const mode = value?.trim().toLowerCase()
	return mode === 'off' || mode === 'dry-run' ? mode : 'apply'
}
