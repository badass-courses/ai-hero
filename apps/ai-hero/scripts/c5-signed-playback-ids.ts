import { closeSync, fsyncSync, mkdirSync, openSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { contentResource } from '../src/db/schema'
import {
	c5SignedPlaybackInventoryQuery,
	hasCurrentSignedId,
	unchangedSinceInventory,
	type C5PlaybackRow,
} from '../src/lib/c5-signed-playback-inventory'
import { provisionC5SignedPlayback } from '../src/lib/c5-signed-playback-assets'
import {
	createMuxSigning,
	OperatorError,
} from '../src/lib/c5-signed-playback-mux'
import { fetchServerPasses } from '../src/lib/signed-playback-server-check'

const LIVE_SERVER = 'https://www.aihero.dev'

async function main() {
	const args = process.argv.slice(2)
	if (args.includes('--help')) {
		console.log(
			'Usage: pnpm exec tsx scripts/c5-signed-playback-ids.ts [--check [--server https://host] | --allow-write [--snapshot /private/path.jsonl]]',
		)
		return
	}
	const allowWrite = args.includes('--allow-write')
	const check = args.includes('--check')
	let server = LIVE_SERVER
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
		else if (args[i] === '--server' && args[i + 1]) server = args[++i]!
		else throw new OperatorError('Unknown or incomplete argument; use --help')
	}
	if (allowWrite && check)
		throw new OperatorError('Use --check or --allow-write, not both')
	if (!/^https:\/\/|^http:\/\/127\.0\.0\.1(:|\/|$)/.test(server))
		throw new OperatorError('--server must be an https address')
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
				// run replaces it. Only --check and a write run ask Mux whose the
				// others are.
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
			const ids = [...new Set(current.map((r) => r.signedPlaybackId!))]
			const live = await fetchServerPasses({
				fetch,
				server,
				playbackIds: ids,
				keyId,
				privateKey,
			})
			if (!live.passes)
				console.log(
					`${new URL(server).host} gave no passes (HTTP ${live.status}). It has no signing key, a different one, or an older build.`,
				)
			const { ok, problems } = await mux.check(
				rows,
				new Map(live.passes?.map((passes, i) => [ids[i]!, passes])),
			)
			for (const [resourceId, found] of problems)
				console.log(JSON.stringify({ resourceId, problems: found }))
			console.log(
				JSON.stringify({
					ok,
					videos: rows.length,
					good: rows.length - problems.size,
				}),
			)
			if (!ok)
				throw new OperatorError(
					'Check failed. Do not switch signed playback on until every video is good',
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
			store: async (row, signedId) => {
				const { resourceId, assetId } = row
				await db
					.update(contentResource)
					.set({
						// One statement, so the id and the asset it belongs to never part.
						fields: sql`JSON_SET(${contentResource.fields}, '$.muxSignedPlaybackId', ${signedId}, '$.muxSignedPlaybackAssetId', ${assetId})`,
					})
					.where(unchangedSinceInventory(row))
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

/** Settles when the run is over. For tests; nothing else imports a script. */
export const finished = main().catch((error) => {
	// DB errors may contain connection strings. Print only our own messages.
	console.error(
		error instanceof OperatorError
			? error.message
			: 'C5 signed playback command failed. Check required env, database access, and any private snapshot.',
	)
	console.error('No public playback IDs were changed.')
	process.exitCode = 1
})
