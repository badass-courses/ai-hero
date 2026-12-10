import type { PurchaseOwnerRehomeOutcome } from './purchase-owner-rehome'
import {
	emptyRehomeCounts,
	parseIds,
	runRehomeBatch,
	type RehomeCounts,
} from './purchase-owner-rehome-batch'

/** What the script needs from a database, injectable so the guards test without one. */
export type RehomeCliDatabase = {
	serverMode(): Promise<{ readOnly: number; superReadOnly: number } | undefined>
	/** Read-only preview of what a re-home would do. */
	preview(purchaseId: string): Promise<PurchaseOwnerRehomeOutcome>
	/**
	 * Apply: sends the owner-changed event for a purchase whose preview shows
	 * work, so the keyed Inngest function does the write (never this process).
	 */
	requestRehome(purchaseId: string): Promise<PurchaseOwnerRehomeOutcome | { status: 'requested' }>
	close(): Promise<unknown>
}

/**
 * The script's whole decision flow. Dry run unless --apply; the target
 * (REPLAY_BACKFILL_TARGET: replica for a dry run, primary for --apply) and the
 * server's own read-only flags must both match the mode before any purchase is
 * read. --apply writes nothing itself: it sends owner-changed events and the
 * per-owner-serialised Inngest function writes. Returns counts only; exitCode is nonzero on any refusal or failure.
 */
export async function runRehomeCli(args: {
	argv: string[]
	env: Record<string, string | undefined>
	readFile: (path: string) => string
	openDatabase: () => Promise<RehomeCliDatabase>
}): Promise<{ apply: number; counts: RehomeCounts; exitCode: number }> {
	const apply = args.argv.includes('--apply')
	let counts = emptyRehomeCounts()
	let exitCode = 0
	let database: RehomeCliDatabase | undefined
	try {
		const idsFile = args.argv
			.find((arg) => arg.startsWith('--ids-file='))
			?.slice('--ids-file='.length)
		if (!idsFile) throw new Error('--ids-file=<path> is required')
		if ((args.env.REPLAY_BACKFILL_TARGET ?? 'replica') !== (apply ? 'primary' : 'replica')) {
			throw new Error('Backfill target does not match the requested mode')
		}
		const ids = parseIds(args.readFile(idsFile))
		counts.requested = ids.length
		database = await args.openDatabase()
		const role = apply ? 0 : 1
		const mode = await database.serverMode()
		// Fail closed if the endpoint cannot prove its server mode.
		if (!mode || mode.readOnly !== role || mode.superReadOnly !== role) {
			throw new Error('Database server mode does not match the requested backfill target')
		}
		const db = database
		counts = await runRehomeBatch(ids, (id) => (apply ? db.requestRehome(id) : db.preview(id)))
		if (counts.errors > 0) exitCode = 1
	} catch {
		counts.errors++
		exitCode = 1
	}
	try {
		await database?.close()
	} catch {
		counts.errors++
		exitCode = 1
	}
	return { apply: Number(apply), counts, exitCode }
}
