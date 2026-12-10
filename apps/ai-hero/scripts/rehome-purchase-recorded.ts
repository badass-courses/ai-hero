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
	emptyRehomeCounts,
	parseIds,
	runRehomeBatch,
} from '../src/lib/subscriber-marketing/purchase-owner-rehome-batch'

let apply = false
let counts = emptyRehomeCounts()
let closeDatabasePool: (() => Promise<unknown>) | undefined

async function main() {
	const args = process.argv.slice(2)
	apply = args.includes('--apply')
	const idsFile = args
		.find((arg) => arg.startsWith('--ids-file='))
		?.slice('--ids-file='.length)
	if (!idsFile) throw new Error('--ids-file=<path> is required')
	const target = process.env.REPLAY_BACKFILL_TARGET ?? 'replica'
	if (target !== (apply ? 'primary' : 'replica')) {
		throw new Error('Backfill target does not match the requested mode')
	}
	const ids = parseIds(readFileSync(idsFile, 'utf8'))
	counts.requested = ids.length

	const database = await import('../src/db/client')
	const { db } = database
	closeDatabasePool = database.closeDatabasePool
	// Fail closed if the endpoint cannot prove its server mode.
	const connection = await database.acquireDatabaseConnection()
	try {
		const [rows] = await connection.query<
			(RowDataPacket & { readOnly: number; superReadOnly: number })[]
		>(
			'SELECT @@global.read_only AS readOnly, @@global.super_read_only AS superReadOnly',
		)
		const role = apply ? 0 : 1
		if (rows[0]?.readOnly !== role || rows[0].superReadOnly !== role) {
			throw new Error(
				'Database server mode does not match the requested backfill target',
			)
		}
	} finally {
		connection.release()
	}

	const [{ DrizzleCaptureMarketingRepository }, { rehomePurchaseRecordedToOwner }, { loadPurchaseOwnerSource }] =
		await Promise.all([
			import('../src/lib/subscriber-marketing/drizzle-capture-repository'),
			import('../src/lib/subscriber-marketing/purchase-owner-rehome'),
			import('../src/lib/subscriber-marketing/purchase-owner-rehome-source'),
		])
	const repository = new DrizzleCaptureMarketingRepository(db)
	counts = await runRehomeBatch(ids, async (purchaseId) =>
		rehomePurchaseRecordedToOwner({
			repository,
			source: await loadPurchaseOwnerSource(db, purchaseId),
			dryRun: !apply,
		}),
	)
	if (counts.errors > 0) process.exitCode = 1
}

main()
	.catch(() => {
		counts.errors++
		process.exitCode = 1
	})
	.finally(async () => {
		await closeDatabasePool?.().catch(() => {
			counts.errors++
			process.exitCode = 1
		})
		console.log(JSON.stringify({ apply: Number(apply), ...counts }))
	})
