/** Pure helpers for scripts/rehome-purchase-recorded.ts, kept apart so they test without a database. */
import type { PurchaseOwnerRehomeOutcome } from './purchase-owner-rehome'

export type RehomeCounts = {
	requested: number
	wouldWrite: number
	/** Owner has no contact: apply creates it and writes the record. */
	wouldCreate: number
	/** Apply: re-home requests sent to Inngest. */
	requestedRehomes: number
	written: number
	skippedAlreadyRecorded: number
	skippedNoContact: number
	skippedOther: number
	errors: number
}

export const emptyRehomeCounts = (): RehomeCounts => ({
	requested: 0,
	wouldWrite: 0,
	wouldCreate: 0,
	requestedRehomes: 0,
	written: 0,
	skippedAlreadyRecorded: 0,
	skippedNoContact: 0,
	skippedOther: 0,
	errors: 0,
})

/** One purchase id per line, or JSON lines with a `purchaseId` field. */
export function parseIds(text: string): string[] {
	const ids = new Set<string>()
	for (const raw of text.split('\n')) {
		const line = raw.trim()
		if (!line) continue
		if (line.startsWith('{')) {
			const id = (JSON.parse(line) as { purchaseId?: unknown }).purchaseId
			if (typeof id === 'string' && id) ids.add(id)
		} else {
			ids.add(line)
		}
	}
	return [...ids]
}

/** Runs every id; a thrown failure is counted, never rethrown. Counts only. */
export async function runRehomeBatch(
	ids: string[],
	rehome: (purchaseId: string) => Promise<PurchaseOwnerRehomeOutcome | { status: 'requested' }>,
): Promise<RehomeCounts> {
	const counts = emptyRehomeCounts()
	counts.requested = ids.length
	for (const id of ids) {
		try {
			const outcome = await rehome(id)
			if (outcome.status === 'requested') counts.requestedRehomes++
			else if (outcome.status === 'would-write') counts.wouldWrite++
			else if (outcome.status === 'would-create') counts.wouldCreate++
			else if (outcome.status === 'written') counts.written++
			else if (outcome.reason === 'already-recorded')
				counts.skippedAlreadyRecorded++
			else if (outcome.reason === 'no-contact') counts.skippedNoContact++
			else counts.skippedOther++
		} catch {
			counts.errors++
		}
	}
	return counts
}
