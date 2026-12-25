import { createPrivateKey, sign } from 'node:crypto'

export type PlaybackTokens = {
	playback: string
	thumbnail: string
	storyboard: string
}

/** What a signed player needs to renew its pass, or to give up on signing. */
export type SignedPlaybackDetails = {
	/** The video resource, for logs. Never a playback id. */
	resourceId: string
	/** What plays if signing stops working for this viewer. */
	publicPlaybackId: string
	/** The pass's expiry on the server's clock, in epoch seconds. */
	expiresAt: number
	ttlSeconds: number
}

export type LessonPlayback = {
	muxPlaybackId: string
	/** Both present for signed playback, both absent for the public id. */
	tokens?: PlaybackTokens
	signed?: SignedPlaybackDetails
}

export const SIGNED_PLAYBACK_TTL_SECONDS = 6 * 60 * 60
export const SIGNED_PLAYBACK_COHORT = 'cohort-xdy1m'

export function signedPlaybackEnabled(flag: string | undefined) {
	return (flag ?? '')
		.split(',')
		.map((id) => id.trim())
		.includes(SIGNED_PLAYBACK_COHORT)
}

/** Server callers only. Each Mux resource needs its own audience. */
export function mintPlaybackTokens({
	playbackId,
	keyId,
	privateKey,
	now = Math.floor(Date.now() / 1000),
}: {
	playbackId: string
	keyId: string
	/** Base64-encoded PEM, never sent to the browser. */
	privateKey: string
	now?: number
}): PlaybackTokens {
	const key = createPrivateKey(Buffer.from(privateKey, 'base64'))
	if (key.asymmetricKeyType !== 'rsa')
		throw new Error('Signing key must be RSA')
	const encode = (value: object) =>
		Buffer.from(JSON.stringify(value)).toString('base64url')
	const token = (aud: string) => {
		const input = `${encode({ alg: 'RS256', typ: 'JWT', kid: keyId })}.${encode(
			{
				sub: playbackId,
				aud,
				iat: now,
				exp: now + SIGNED_PLAYBACK_TTL_SECONDS,
			},
		)}`
		return `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`
	}
	return {
		playback: token('v'),
		thumbnail: token('t'),
		storyboard: token('s'),
	}
}

export function selectLessonPlayback({
	resourceId,
	publicPlaybackId,
	signedPlaybackId,
	signedPlaybackAssetId,
	assetId,
	canView,
	openLesson,
	flag,
	keyId,
	privateKey,
	mint = mintPlaybackTokens,
	now = Math.floor(Date.now() / 1000),
	log,
}: {
	resourceId: string
	publicPlaybackId: string
	signedPlaybackId?: string | null
	/** The Mux asset the signed id was made for. */
	signedPlaybackAssetId?: string | null
	/** The Mux asset the video resource points at now. */
	assetId?: string | null
	canView: boolean
	/** Free or public in this workshop: nothing to sign. */
	openLesson: boolean
	flag?: string
	keyId?: string
	privateKey?: string
	mint?: typeof mintPlaybackTokens
	now?: number
	log: (event: string, data: Record<string, string | number>) => void
}): LessonPlayback | null {
	if (!canView) return null
	const unsigned = { muxPlaybackId: publicPlaybackId }
	if (!signedPlaybackEnabled(flag) || openLesson || !signedPlaybackId)
		return unsigned
	const fallback = (reason: string) => {
		log('video.signed_playback.fallback', { resourceId, reason })
		return unsigned
	}
	// A signed id belongs to one asset. Every writer that replaces a video
	// (course sync, the upload pipeline, the resources API) keeps the fields it
	// does not know, so a leftover id is expected here, not an error.
	if (!assetId || signedPlaybackAssetId !== assetId)
		return fallback('asset_changed')
	if (!keyId || !privateKey) return fallback('missing_keys')
	const start = performance.now()
	try {
		const tokens = mint({
			playbackId: signedPlaybackId,
			keyId,
			privateKey,
			now,
		})
		log('video.signed_playback.minted', {
			resourceId,
			ms: Math.round(performance.now() - start),
		})
		return {
			muxPlaybackId: signedPlaybackId,
			tokens,
			signed: {
				resourceId,
				publicPlaybackId,
				expiresAt: now + SIGNED_PLAYBACK_TTL_SECONDS,
				ttlSeconds: SIGNED_PLAYBACK_TTL_SECONDS,
			},
		}
	} catch {
		// Never log the exception: crypto errors can contain key material.
		return fallback('mint_failed')
	}
}
