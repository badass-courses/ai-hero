/**
 * Re-home `purchase.recorded` for purchases that changed owner. Counts only,
 * never ids or addresses. Dry run unless --apply.
 *
 *   pnpm exec tsx scripts/rehome-purchase-recorded.ts --ids-file=<path> [--apply]
 *
 * --ids-file is read at run time: one purchase id per line, or JSON lines with
 * a `purchaseId` field. Keep it out of git. Dry run needs
 * REPLAY_BACKFILL_TARGET=replica (read-only database); --apply needs
 * REPLAY_BACKFILL_TARGET=primary, writes ContactEvents (and creates a contact
 * for an owner who has none) through the same code the live path uses, and
 * leaves delivery to drovr to the ContactEvent profile-sync reconcile. A
 * second apply writes nothing: one record per (purchase, owner).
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
	const [{ DrizzleCaptureMarketingRepository }, { rehomePurchaseRecordedToOwner }, { loadPurchaseOwnerSource }] =
		await Promise.all([
			import('../src/lib/subscriber-marketing/drizzle-capture-repository'),
			import('../src/lib/subscriber-marketing/purchase-owner-rehome'),
			import('../src/lib/subscriber-marketing/purchase-owner-rehome-source'),
		])
	const repository = new DrizzleCaptureMarketingRepository(db)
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
		async rehome(purchaseId, dryRun) {
			return rehomePurchaseRecordedToOwner({
				repository,
				source: await loadPurchaseOwnerSource(db, purchaseId),
				dryRun,
			})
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
