import {
	hasCurrentSignedId,
	type C5PlaybackRow,
} from './c5-signed-playback-inventory'

export type PlaybackSnapshot = {
	resourceId: string
	assetId: string
	newSignedId: string | null
	phase: 'before_mux' | 'before_database' | 'stored'
}

/** Serial operator-only migration. Recover Mux successes even after a DB failure. */
export async function provisionC5SignedPlayback(
	rows: C5PlaybackRow[],
	io: {
		getSignedIds: (assetId: string) => Promise<string[]>
		createSignedId: (assetId: string) => Promise<string>
		/** Throws unless Mux plays this ID with our pass and refuses it without. */
		provePlayable: (signedId: string) => Promise<void>
		snapshot: (entry: PlaybackSnapshot) => void
		/** `row` is what the inventory read. Refuse if it has changed since. */
		store: (row: C5PlaybackRow, signedId: string) => Promise<void>
	},
) {
	const onMux = new Map<string, string[]>()
	let stored = 0
	let proved = false
	for (const row of rows) {
		if (!row.assetId || !row.publicPlaybackId)
			throw new Error('Video is missing its Mux asset or public playback ID')
		// Ask Mux even about a video that looks done. A stored ID can belong to
		// another video, and only Mux knows whose it is.
		const existing =
			onMux.get(row.assetId) ?? (await io.getSignedIds(row.assetId))
		onMux.set(row.assetId, existing)
		if (hasCurrentSignedId(row) && existing.includes(row.signedPlaybackId!))
			continue
		// Recover any signed ID already on Mux; never create a second one.
		let signedId = existing[0]
		if (!signedId) {
			io.snapshot({
				resourceId: row.resourceId,
				assetId: row.assetId,
				newSignedId: null,
				phase: 'before_mux',
			})
			signedId = await io.createSignedId(row.assetId)
			onMux.set(row.assetId, [signedId])
		}
		// One proof covers the run: the same key signs every ID.
		if (!proved) {
			await io.provePlayable(signedId)
			proved = true
		}
		io.snapshot({
			resourceId: row.resourceId,
			assetId: row.assetId,
			newSignedId: signedId,
			phase: 'before_database',
		})
		await io.store(row, signedId)
		io.snapshot({
			resourceId: row.resourceId,
			assetId: row.assetId,
			newSignedId: signedId,
			phase: 'stored',
		})
		stored++
	}
	return { stored }
}
