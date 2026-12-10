/**
 * Re-home `purchase.recorded` for purchases that changed owner. Counts only,
 * never ids or addresses. Dry run unless --apply.
 *
 *   pnpm exec tsx scripts/rehome-purchase-recorded.ts --ids-file=<path> [--apply]
 *
 * --ids-file is read at run time: one purchase id per line, or JSON lines with
 * a `purchaseId` field. Keep it out of git. Dry run needs
 * REPLAY_BACKFILL_TARGET=replica (read-only database); --apply needs
 * REPLAY_BACKFILL_TARGET=primary. --apply writes nothing itself: for each
 * purchase whose preview shows work it sends `ai-hero/purchase.owner-changed`
 * (needs INNGEST_EVENT_KEY), and the per-owner-serialised Inngest function
 * does the write, so replay can overlap live runs without duplicating
 * contacts. Dry run counts: wouldWrite (an owner contact gets the record),
 * wouldCreate (the owner has no contact; apply creates one). Delivery to drovr
 * is left to the ContactEvent profile-sync reconcile. Re-running after the
 * function has finished requests nothing: one record per (purchase, owner).
 */
import { readFileSync } from 'node:fs'

import type { RowDataPacket } from 'mysql2'

import {
	runRehomeCli,
	type RehomeCliDatabase,
} from '../src/lib/subscriber-marketing/purchase-owner-rehome-cli'

async function openDatabase(): Promise<RehomeCliDatabase> {
	const database = await import('../src/db/client')
	const { db } = database
	const [
		{ DrizzleCaptureMarketingRepository },
		{ rehomePurchaseRecordedToOwner },
		{ loadPurchaseOwnerSource },
		{ inngest },
		{ PURCHASE_OWNER_CHANGED_EVENT },
	] =
		await Promise.all([
			import('../src/lib/subscriber-marketing/drizzle-capture-repository'),
			import('../src/lib/subscriber-marketing/purchase-owner-rehome'),
			import('../src/lib/subscriber-marketing/purchase-owner-rehome-source'),
			import('../src/inngest/inngest.server'),
			import('../src/inngest/events/purchase-owner'),
		])
	const repository = new DrizzleCaptureMarketingRepository(db)
	const preview: RehomeCliDatabase['preview'] = async (purchaseId) =>
		rehomePurchaseRecordedToOwner({
			repository,
			source: await loadPurchaseOwnerSource(db, purchaseId),
			dryRun: true,
		})
	return {
		async serverMode() {
			const connection = await database.acquireDatabaseConnection()
			try {
				const [rows] = await connection.query<
					(RowDataPacket & { readOnly: number; superReadOnly: number })[]
				>(
					'SELECT @@global.read_only AS readOnly, @@global.super_read_only AS superReadOnly',
				)
				return rows[0]
			} finally {
				connection.release()
			}
		},
		preview,
		async requestRehome(purchaseId) {
			const outcome = await preview(purchaseId)
			if (outcome.status !== 'would-write' && outcome.status !== 'would-create') return outcome
			await inngest.send({
				name: PURCHASE_OWNER_CHANGED_EVENT,
				data: { purchaseId, via: 'replay-script' },
			})
			return { status: 'requested' as const }
		},
		close: () => database.closeDatabasePool(),
	}
}

runRehomeCli({
	argv: process.argv.slice(2),
	env: process.env,
	readFile: (path) => readFileSync(path, 'utf8'),
	openDatabase,
}).then(({ apply, counts, exitCode }) => {
	process.exitCode = exitCode
	console.log(JSON.stringify({ apply, ...counts }))
})
