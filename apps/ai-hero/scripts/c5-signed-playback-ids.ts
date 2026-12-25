import { closeSync, fsyncSync, mkdirSync, openSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { contentResource } from '../src/db/schema'
import {
	c5SignedPlaybackInventoryQuery,
	hasCurrentSignedId,
	type C5PlaybackRow,
} from '../src/lib/c5-signed-playback-inventory'
import { provisionC5SignedPlayback } from '../src/lib/c5-signed-playback-assets'
import {
	createMuxSigning,
	OperatorError,
	spreadSample,
} from '../src/lib/c5-signed-playback-mux'

const CHECK_SAMPLE = 5

async function main() {
	const args = process.argv.slice(2)
	if (args.includes('--help')) {
		console.log(
			'Usage: pnpm exec tsx scripts/c5-signed-playback-ids.ts [--check | --allow-write [--snapshot /private/path.jsonl]]',
		)
		return
	}
	const allowWrite = args.includes('--allow-write')
	const check = args.includes('--check')
	let snapshotPath = join(
		homedir(),
		'.cache',
		'aih-signed-playback',
		`${Date.now()}.jsonl`,
	)
	for (let i = 0; i < args.length; i++) {
		if (args[i] === '--allow-write' || args[i] === '--check') continue
		if (args[i] === '--snapshot' && args[i + 1])
			snapshotPath = resolve(args[++i]!)
		else throw new OperatorError('Unknown or incomplete argument; use --help')
	}
	if (allowWrite && check)
		throw new OperatorError('Use --check or --allow-write, not both')
	if (!process.env.DATABASE_URL)
		throw new OperatorError(
			'DATABASE_URL is required (read-only access is enough for a dry run or --check)',
		)
	const { db, closeDatabasePool } = await import('../src/db/client')
	let journal: number | undefined
	try {
		const result = await db.execute(c5SignedPlaybackInventoryQuery())
		const rows = [
			...new Map(
				(result.rows as C5PlaybackRow[]).map((row) => [row.resourceId, row]),
			).values(),
		]
		const current = rows.filter(hasCurrentSignedId)
		if (!check)
			for (const row of rows) {
				console.log(
					JSON.stringify({
						resourceId: row.resourceId,
						assetId: row.assetId,
						hasSignedPlaybackId: hasCurrentSignedId(row),
					}),
				)
			}
		console.log(
			JSON.stringify({
				dryRun: !allowWrite,
				videos: rows.length,
				assets: new Set(rows.map((r) => r.assetId).filter(Boolean)).size,
				alreadySigned: current.length,
				// Left from an asset the video no longer uses. Not played; a write
				// run replaces it.
				signedForAnotherAsset: rows.filter(
					(r) => r.signedPlaybackId && !hasCurrentSignedId(r),
				).length,
				missingAsset: rows.filter((r) => !r.assetId).length,
			}),
		)
		if (!allowWrite && !check) return // No Mux request, snapshot, or write.

		const {
			MUX_ACCESS_TOKEN_ID: accessTokenId,
			MUX_SECRET_KEY: secretKey,
			MUX_SIGNING_KEY_ID: keyId,
			MUX_SIGNING_KEY_PRIVATE: privateKey,
		} = process.env
		if (!accessTokenId || !secretKey || !keyId || !privateKey)
			throw new OperatorError(
				'MUX_ACCESS_TOKEN_ID, MUX_SECRET_KEY, MUX_SIGNING_KEY_ID and MUX_SIGNING_KEY_PRIVATE are required',
			)
		const mux = createMuxSigning({
			fetch,
			accessTokenId,
			secretKey,
			keyId,
			privateKey,
		})
		// Before anything is created or stored, in both modes.
		await mux.assertKeyInAccount()

		if (check) {
			const { ok, ...counts } = await mux.check(
				spreadSample(current, CHECK_SAMPLE).map((r) => r.signedPlaybackId!),
			)
			console.log(JSON.stringify({ ok, ...counts }))
			if (!ok)
				throw new OperatorError(
					'Check failed. Every sampled video must play with a pass and be refused without one',
				)
			return
		}

		if (rows.some((r) => !r.assetId || !r.publicPlaybackId))
			throw new OperatorError(
				'Inventory has incomplete assets; refusing writes',
			)
		mkdirSync(dirname(snapshotPath), { recursive: true, mode: 0o700 })
		journal = openSync(snapshotPath, 'wx', 0o600)
		console.log(`Snapshot: ${snapshotPath}`)
		const counts = await provisionC5SignedPlayback(rows, {
			getSignedIds: mux.getSignedIds,
			createSignedId: mux.createSignedId,
			provePlayable: mux.assertPlays,
			snapshot: (entry) => {
				writeSync(journal!, `${JSON.stringify(entry)}\n`)
				fsyncSync(journal!) // Durable intent before Mux; durable signed ID before DB.
			},
			store: async (resourceId, assetId, signedId) => {
				await db
					.update(contentResource)
					.set({
						// One statement, so the id and the asset it belongs to never part.
						fields: sql`JSON_SET(${contentResource.fields}, '$.muxSignedPlaybackId', ${signedId}, '$.muxSignedPlaybackAssetId', ${assetId})`,
					})
					.where(
						and(
							eq(contentResource.id, resourceId),
							eq(contentResource.type, 'videoResource'),
							isNull(contentResource.deletedAt),
							// Unchanged since the inventory, and not already done.
							sql`${contentResource.fields}->>'$.muxAssetId' = ${assetId}`,
							sql`(COALESCE(${contentResource.fields}->>'$.muxSignedPlaybackId', '') = '' OR COALESCE(${contentResource.fields}->>'$.muxSignedPlaybackAssetId', '') <> ${assetId})`,
						),
					)
				const [stored] = await db
					.select({ fields: contentResource.fields })
					.from(contentResource)
					.where(eq(contentResource.id, resourceId))
				if (
					stored?.fields?.muxSignedPlaybackId !== signedId ||
					stored.fields.muxSignedPlaybackAssetId !== assetId
				)
					throw new OperatorError(
						'Signed ID readback failed; stop and inspect the snapshot',
					)
			},
		})
		console.log(JSON.stringify(counts))
	} finally {
		if (journal !== undefined) closeSync(journal)
		await closeDatabasePool()
	}
}

main().catch((error) => {
	// DB errors may contain connection strings. Print only our own messages.
	console.error(
		error instanceof OperatorError
			? error.message
			: 'C5 signed playback command failed. Check required env, database access, and any private snapshot.',
	)
	console.error('No public playback IDs were changed.')
	process.exitCode = 1
})
