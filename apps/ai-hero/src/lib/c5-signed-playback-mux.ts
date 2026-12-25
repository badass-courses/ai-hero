import {
	hasCurrentSignedId,
	type C5PlaybackRow,
} from './c5-signed-playback-inventory'
import { mintPlaybackTokens } from './signed-playback'

/** A failure whose message holds no secrets, so the script may print it. */
export class OperatorError extends Error {}

/** What a check can find wrong with one video. */
export type VideoProblem =
	/** No signed id stored, or one stored for an asset it no longer has. */
	| 'not_signed'
	/** Mux does not list the stored signed id on this video's own asset. */
	| 'another_videos_id'
	| 'no_play_with_operator_pass'
	| 'no_play_with_server_pass'
	| 'plays_without_pass'
	/** The fallback is dead, so a signing failure would stop this video. */
	| 'public_id_dead'

/** Rate limits: Mux allows a handful of API calls a second. */
const CHECK_AT_ONCE = 4
const TRIES = 6

/**
 * Everything the operator script asks of Mux. `fetch` comes in so tests never
 * reach the network. No method prints or throws a response body, a credential
 * or a playback id.
 */
export function createMuxSigning({
	fetch,
	accessTokenId,
	secretKey,
	keyId,
	privateKey,
	wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
	fetch: typeof globalThis.fetch
	accessTokenId: string
	secretKey: string
	keyId: string
	privateKey: string
	wait?: (ms: number) => Promise<void>
}) {
	const authorization = `Basic ${Buffer.from(`${accessTokenId}:${secretKey}`).toString('base64')}`
	const callMux = async (path: string, body?: object) => {
		for (let attempt = 1; ; attempt++) {
			const response = await fetch(`https://api.mux.com${path}`, {
				method: body ? 'POST' : 'GET',
				headers: {
					Authorization: authorization,
					'Content-Type': 'application/json',
				},
				...(body ? { body: JSON.stringify(body) } : {}),
				signal: AbortSignal.timeout(30_000),
			})
			// 429 means Mux did nothing, so asking again is safe for a create too.
			if (response.status !== 429 || attempt === TRIES) return response
			await wait(1000 * attempt)
		}
	}

	const assetRequest = async (assetId: string, create = false) => {
		const response = await callMux(
			`/video/v1/assets/${encodeURIComponent(assetId)}${create ? '/playback-ids' : ''}`,
			create ? { policy: 'signed' } : undefined,
		)
		if (!response.ok)
			throw new OperatorError(
				`Mux ${create ? 'create' : 'read'} failed: HTTP ${response.status}`,
			)
		return response.json() as Promise<{
			data: {
				id?: string
				policy?: string
				playback_ids?: { id: string; policy: string }[]
			}
		}>
	}
	const getSignedIds = async (assetId: string) =>
		(await assetRequest(assetId)).data.playback_ids
			?.filter((p) => p.policy === 'signed')
			.map((p) => p.id) ?? []

	const mint = (playbackId: string) => {
		try {
			return mintPlaybackTokens({
				playbackId,
				keyId,
				privateKey,
				now: Math.floor(Date.now() / 1000),
			}).playback
		} catch {
			throw new OperatorError('MUX_SIGNING_KEY_PRIVATE is not a usable key')
		}
	}

	const streamUrl = (playbackId: string, pass?: string) =>
		`https://stream.mux.com/${encodeURIComponent(playbackId)}.m3u8${pass ? `?token=${pass}` : ''}`
	const get = (url: string) =>
		fetch(url, { signal: AbortSignal.timeout(30_000) })

	/** The first thing a playlist lists after a line starting with `tag`. */
	const readPlaylist = async (url: string, tag: string) => {
		const response = await get(url)
		if (!response.ok) return null
		const lines = (await response.text()).split('\n').map((l) => l.trim())
		if (lines[0] !== '#EXTM3U') return null
		const at = lines.findIndex((line) => line.startsWith(tag))
		const next = lines.slice(at).find((line) => line && !line.startsWith('#'))
		return at < 0 || !next ? null : new URL(next, response.url || url).href
	}
	/** As a player does it: the playlist, one quality, and a piece of video. */
	const plays = async (playbackId: string, pass?: string) => {
		try {
			const quality = await readPlaylist(
				streamUrl(playbackId, pass),
				'#EXT-X-STREAM-INF',
			)
			const segment = quality && (await readPlaylist(quality, '#EXTINF'))
			if (!segment) return false
			const video = await get(segment)
			return video.ok && (await video.arrayBuffer()).byteLength > 0
		} catch {
			return false
		}
	}
	const refusedWithoutPass = async (playbackId: string) => {
		const { status } = await get(streamUrl(playbackId))
		return status === 401 || status === 403
	}

	const problemsWith = async (
		row: C5PlaybackRow,
		serverPass: string | undefined,
	): Promise<VideoProblem[]> => {
		const problems: VideoProblem[] = []
		const { assetId, signedPlaybackId, publicPlaybackId } = row
		if (!publicPlaybackId || !(await plays(publicPlaybackId)))
			problems.push('public_id_dead')
		if (!assetId || !signedPlaybackId || !hasCurrentSignedId(row))
			return [...problems, 'not_signed']
		if (!(await getSignedIds(assetId)).includes(signedPlaybackId))
			problems.push('another_videos_id')
		if (!(await plays(signedPlaybackId, mint(signedPlaybackId))))
			problems.push('no_play_with_operator_pass')
		if (!serverPass || !(await plays(signedPlaybackId, serverPass)))
			problems.push('no_play_with_server_pass')
		if (!(await refusedWithoutPass(signedPlaybackId)))
			problems.push('plays_without_pass')
		return problems
	}

	return {
		/** The key id must exist in the account the API credentials belong to. */
		async assertKeyInAccount() {
			mint('key-check')
			const response = await callMux(
				`/system/v1/signing-keys/${encodeURIComponent(keyId)}`,
			)
			if (response.status === 404)
				throw new OperatorError(
					'MUX_SIGNING_KEY_ID is not a signing key in this Mux account; nothing was changed',
				)
			if (!response.ok)
				throw new OperatorError(
					`Could not confirm the signing key: HTTP ${response.status}. The Mux access token needs to read System signing keys; nothing was changed`,
				)
		},
		getSignedIds,
		async createSignedId(assetId: string) {
			const { id, policy } = (await assetRequest(assetId, true)).data
			if (!id)
				throw new OperatorError(
					'Mux create response missing playback ID; rerun to recover from Mux',
				)
			if (policy !== 'signed')
				throw new OperatorError(
					'Mux did not make a signed playback ID; stop and inspect the asset',
				)
			return id
		},
		/**
		 * The key id can be right and the private half wrong. Only playing a video
		 * shows that, so this runs before the first database write. A new id can
		 * take a moment to work.
		 */
		async assertPlays(playbackId: string) {
			for (let attempt = 1; ; attempt++) {
				const playsWithPass = await plays(playbackId, mint(playbackId))
				const refused = await refusedWithoutPass(playbackId)
				if (playsWithPass && refused) return
				if (attempt === TRIES)
					throw new OperatorError(
						playsWithPass
							? 'Mux played a signed ID without a pass; nothing was stored for it'
							: 'Mux refused a pass signed with MUX_SIGNING_KEY_PRIVATE; nothing was stored for it',
					)
				await wait(2000)
			}
		},
		/**
		 * Every video, not a sample: one wrong id shows a learner the wrong
		 * lesson. `serverPasses` are the live server's, by signed playback id.
		 */
		async check(rows: C5PlaybackRow[], serverPasses: Map<string, string>) {
			const found = new Map<string, VideoProblem[]>()
			const queue = [...rows]
			await Promise.all(
				Array.from({ length: CHECK_AT_ONCE }, async () => {
					for (let row = queue.shift(); row; row = queue.shift()) {
						const pass =
							row.signedPlaybackId && serverPasses.get(row.signedPlaybackId)
						const problems = await problemsWith(row, pass || undefined)
						if (problems.length) found.set(row.resourceId, problems)
					}
				}),
			)
			return { ok: rows.length > 0 && found.size === 0, problems: found }
		},
	}
}
