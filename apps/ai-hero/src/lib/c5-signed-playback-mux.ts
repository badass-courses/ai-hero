import { mintPlaybackTokens } from './signed-playback'

/** A failure whose message holds no secrets, so the script may print it. */
export class OperatorError extends Error {}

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
	const callMux = (path: string, body?: object) =>
		fetch(`https://api.mux.com${path}`, {
			method: body ? 'POST' : 'GET',
			headers: {
				Authorization: authorization,
				'Content-Type': 'application/json',
			},
			...(body ? { body: JSON.stringify(body) } : {}),
			signal: AbortSignal.timeout(30_000),
		})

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
			data: { id?: string; playback_ids?: { id: string; policy: string }[] }
		}>
	}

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
	const playlistStatus = async (playbackId: string, pass?: string) => {
		const response = await fetch(
			`https://stream.mux.com/${encodeURIComponent(playbackId)}.m3u8${pass ? `?token=${pass}` : ''}`,
			{ signal: AbortSignal.timeout(30_000) },
		)
		if (!response.ok) return response.status
		return (await response.text()).startsWith('#EXTM3U') ? 200 : 0
	}

	/** Does Mux play this id with a pass, and refuse it without one? */
	const probe = async (playbackId: string) => {
		const pass = mint(playbackId)
		const withPass = await playlistStatus(playbackId, pass)
		const without = await playlistStatus(playbackId)
		return {
			playsWithPass: withPass === 200,
			refusedWithout: without === 401 || without === 403,
		}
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
		async getSignedIds(assetId: string) {
			return (
				(await assetRequest(assetId)).data.playback_ids
					?.filter((p) => p.policy === 'signed')
					.map((p) => p.id) ?? []
			)
		},
		async createSignedId(assetId: string) {
			const { id } = (await assetRequest(assetId, true)).data
			if (!id)
				throw new OperatorError(
					'Mux create response missing playback ID; rerun to recover from Mux',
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
				const { playsWithPass, refusedWithout } = await probe(playbackId)
				if (playsWithPass && refusedWithout) return
				if (attempt === 5)
					throw new OperatorError(
						playsWithPass
							? 'Mux played a signed ID without a pass; nothing was stored for it'
							: 'Mux refused a pass signed with MUX_SIGNING_KEY_PRIVATE; nothing was stored for it',
					)
				await wait(2000)
			}
		},
		/** Counts only. */
		async check(playbackIds: string[]) {
			const counts = {
				checked: 0,
				playedWithPass: 0,
				refusedWithoutPass: 0,
			}
			for (const playbackId of playbackIds) {
				const result = await probe(playbackId)
				counts.checked++
				if (result.playsWithPass) counts.playedWithPass++
				if (result.refusedWithout) counts.refusedWithoutPass++
			}
			const ok =
				counts.checked > 0 &&
				counts.playedWithPass === counts.checked &&
				counts.refusedWithoutPass === counts.checked
			return { ok, ...counts }
		},
	}
}

/** A few ids spread across the list, so one workshop cannot stand for all. */
export function spreadSample<T>(items: T[], size: number) {
	if (items.length <= size) return items
	return Array.from(
		{ length: size },
		(_, i) => items[Math.floor((i * items.length) / size)]!,
	)
}
