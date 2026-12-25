import {
	hasCurrentSignedId,
	type C5PlaybackRow,
} from './c5-signed-playback-inventory'
import { mintPlaybackTokens, type PlaybackTokens } from './signed-playback'

/** A failure whose message holds no secrets, so the script may print it. */
export class OperatorError extends Error {}

/** What a check can find wrong with one video. */
export type VideoProblem =
	/** No signed id stored, or one stored for an asset it no longer has. */
	| 'not_signed'
	/** Mux does not list the stored signed id on this video's own asset. */
	| 'another_videos_id'
	/** Nor the public id: the fallback would show a different video. */
	| 'another_videos_public_id'
	/** What Mux would not give for a pass, and whose key made the pass. */
	| `no_${'play' | '480p' | 'poster' | 'storyboard'}_with_${'operator' | 'server'}_pass`
	| 'plays_without_pass'
	/** The fallback is dead, so a signing failure would stop this video. */
	| 'public_id_dead'
	/** Mux did not answer, so nothing is known about this video. */
	| 'mux_unreachable'

class MuxUnreachable extends OperatorError {
	constructor() {
		super('Could not reach Mux')
	}
}
const unreachable = () => {
	throw new MuxUnreachable()
}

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
			}).catch(unreachable)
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
	const getIds = async (assetId: string) =>
		(await assetRequest(assetId)).data.playback_ids ?? []
	const getSignedIds = async (assetId: string) =>
		(await getIds(assetId))
			.filter((p) => p.policy === 'signed')
			.map((p) => p.id)

	const mint = (playbackId: string) => {
		try {
			return mintPlaybackTokens({
				playbackId,
				keyId,
				privateKey,
				now: Math.floor(Date.now() / 1000),
			})
		} catch {
			throw new OperatorError('MUX_SIGNING_KEY_PRIVATE is not a usable key')
		}
	}

	const streamUrl = (playbackId: string, pass?: string) =>
		`https://stream.mux.com/${encodeURIComponent(playbackId)}.m3u8${pass ? `?token=${pass}` : ''}`
	const get = (url: string) =>
		fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(unreachable)
	const loads = async (url: string) => {
		const response = await get(url)
		const body = await response.arrayBuffer().catch(unreachable)
		return response.ok && body.byteLength > 0
	}

	/** The first thing a playlist lists after a line starting with `tag`. */
	const readPlaylist = async (url: string, tag: string) => {
		const response = await get(url)
		if (!response.ok) return null
		const text = await response.text().catch(unreachable)
		const lines = text.split('\n').map((l) => l.trim())
		if (lines[0] !== '#EXTM3U') return null
		const at = lines.findIndex((line) => line.startsWith(tag))
		const next = lines.slice(at).find((line) => line && !line.startsWith('#'))
		return at < 0 || !next ? null : new URL(next, response.url || url).href
	}
	/** As a player does it: the playlist, one quality, and a piece of video. */
	const plays = async (playbackId: string, pass?: string) => {
		const quality = await readPlaylist(
			streamUrl(playbackId, pass),
			'#EXT-X-STREAM-INF',
		)
		const segment = quality && (await readPlaylist(quality, '#EXTINF'))
		return Boolean(segment && (await loads(segment)))
	}
	const imageLoads = (playbackId: string, file: string, pass: string) =>
		loads(
			`https://image.mux.com/${encodeURIComponent(playbackId)}/${file}?token=${pass}`,
		)
	const refusedWithoutPass = async (playbackId: string) => {
		const { status } = await get(streamUrl(playbackId))
		return status === 401 || status === 403
	}

	const problemsWith = async (
		row: C5PlaybackRow,
		serverPasses: PlaybackTokens | undefined,
	): Promise<VideoProblem[]> => {
		const problems: VideoProblem[] = []
		const { assetId, signedPlaybackId, publicPlaybackId } = row
		const ids = assetId ? await getIds(assetId) : []
		const isOnAsset = (id: string, policy: string) =>
			ids.some((p) => p.id === id && p.policy === policy)
		if (!publicPlaybackId || !(await plays(publicPlaybackId)))
			problems.push('public_id_dead')
		else if (assetId && !isOnAsset(publicPlaybackId, 'public'))
			problems.push('another_videos_public_id')
		if (!assetId || !signedPlaybackId || !hasCurrentSignedId(row))
			return [...problems, 'not_signed']
		if (!isOnAsset(signedPlaybackId, 'signed'))
			problems.push('another_videos_id')
		for (const [whose, passes] of [
			['operator', mint(signedPlaybackId)],
			['server', serverPasses],
		] as const) {
			if (!passes || !(await plays(signedPlaybackId, passes.playback))) {
				problems.push(`no_play_with_${whose}_pass`)
				continue // The key or the id is wrong. The rest would say it again.
			}
			if (!(await plays(signedPlaybackId, passes.playbackAllowing480p)))
				problems.push(`no_480p_with_${whose}_pass`)
			for (const [what, file, pass] of [
				['poster', 'thumbnail.webp', passes.thumbnail],
				['storyboard', 'storyboard.vtt', passes.storyboard],
			] as const)
				if (!(await imageLoads(signedPlaybackId, file, pass)))
					problems.push(`no_${what}_with_${whose}_pass`)
		}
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
				const pass = mint(playbackId).playback
				const answer = await (async () => ({
					playsWithPass: await plays(playbackId, pass),
					refused: await refusedWithoutPass(playbackId),
				}))().catch((error: unknown) => {
					if (error instanceof MuxUnreachable) return null
					throw error
				})
				if (answer?.playsWithPass && answer.refused) return
				if (attempt === TRIES)
					throw new OperatorError(
						!answer
							? 'Could not reach Mux to test a signed ID; nothing was stored for it'
							: answer.playsWithPass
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
		async check(
			rows: C5PlaybackRow[],
			serverPasses: Map<string, PlaybackTokens>,
		) {
			const found = new Map<string, VideoProblem[]>()
			const queue = [...rows]
			await Promise.all(
				Array.from({ length: CHECK_AT_ONCE }, async () => {
					for (let row = queue.shift(); row; row = queue.shift()) {
						const problems = await problemsWith(
							row,
							serverPasses.get(row.signedPlaybackId ?? ''),
						).catch((error: unknown): VideoProblem[] => {
							if (error instanceof MuxUnreachable) return ['mux_unreachable']
							throw error
						})
						if (problems.length) found.set(row.resourceId, problems)
					}
				}),
			)
			return { ok: rows.length > 0 && found.size === 0, problems: found }
		},
	}
}
