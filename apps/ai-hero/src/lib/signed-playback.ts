import { createPrivateKey, sign } from 'node:crypto'

import {
	MUX_DEFAULT_MIN_RESOLUTION,
	MUX_LOW_MIN_RESOLUTION,
	MUX_MAX_RESOLUTION,
} from './mux-player-prefs'

export type PlaybackTokens = {
	playback: string
	/** The same pass, for a viewer who allows 480p. */
	playbackAllowing480p: string
	thumbnail: string
	storyboard: string
}

/** What a signed player needs to renew its pass, or to give up on signing. */
export type SignedPlaybackDetails = {
	/** The Mux asset, for logs. Nothing plays from it, unlike a playback id. */
	assetId: string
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
/** For the test account: long enough to start a video, short enough to wait for. */
export const SIGNED_PLAYBACK_TEST_TTL_SECONDS = 2 * 60
export const SIGNED_PLAYBACK_COHORT = 'cohort-xdy1m'

export function signedPlaybackEnabled(flag: string | undefined) {
	return (flag ?? '')
		.split(',')
		.map((id) => id.trim())
		.includes(SIGNED_PLAYBACK_COHORT)
}

/**
 * The one user in `AIH_SIGNED_PLAYBACK_TEST_USER`, or null for nobody. A list, a
 * wildcard, an email address or a stray space is a mistake, not a user.
 */
export function signedPlaybackTestUser(setting: string | undefined) {
	return setting && /^[A-Za-z0-9_-]{1,255}$/.test(setting) ? setting : null
}

/** Signs `claims` with the Mux signing key. Server and operator only. */
export function signWithMuxKey({
	claims,
	keyId,
	privateKey,
}: {
	claims: object
	keyId: string
	/** Base64-encoded PEM, never sent to the browser. */
	privateKey: string
}) {
	const key = createPrivateKey(Buffer.from(privateKey, 'base64'))
	if (key.asymmetricKeyType !== 'rsa')
		throw new Error('Signing key must be RSA')
	const encode = (value: object) =>
		Buffer.from(JSON.stringify(value)).toString('base64url')
	const input = `${encode({ alg: 'RS256', typ: 'JWT', kid: keyId })}.${encode(claims)}`
	return `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`
}

/**
 * Server callers only. Each Mux resource needs its own audience.
 *
 * With a pass, Mux ignores limits in the URL and Mux Player leaves them out,
 * so whatever the player asks for on an open video has to be a claim here.
 */
export function mintPlaybackTokens({
	playbackId,
	keyId,
	privateKey,
	thumbnailTime = 0,
	ttlSeconds = SIGNED_PLAYBACK_TTL_SECONDS,
	now = Math.floor(Date.now() / 1000),
}: {
	playbackId: string
	keyId: string
	/** Base64-encoded PEM, never sent to the browser. */
	privateKey: string
	/** The poster's second. */
	thumbnailTime?: number
	ttlSeconds?: number
	now?: number
}): PlaybackTokens {
	const token = (aud: string, limits?: object) =>
		signWithMuxKey({
			claims: {
				sub: playbackId,
				aud,
				iat: now,
				exp: now + ttlSeconds,
				...limits,
			},
			keyId,
			privateKey,
		})
	const playback = (min_resolution: string) =>
		token('v', {
			min_resolution,
			max_resolution: MUX_MAX_RESOLUTION,
			// Mux lists each quality on a second network too, so the player can
			// change over when one is down.
			redundant_streams: true,
		})
	return {
		playback: playback(MUX_DEFAULT_MIN_RESOLUTION),
		playbackAllowing480p: playback(MUX_LOW_MIN_RESOLUTION),
		thumbnail: token('t', { time: thumbnailTime }),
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
	thumbnailTime,
	flag,
	testViewer = false,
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
	thumbnailTime?: number
	flag?: string
	/** The test account: signed whatever the flag says, for two minutes. */
	testViewer?: boolean
	keyId?: string
	privateKey?: string
	mint?: typeof mintPlaybackTokens
	now?: number
	log: (event: string, data: Record<string, string | number>) => void
}): LessonPlayback | null {
	if (!canView) return null
	const unsigned = { muxPlaybackId: publicPlaybackId }
	const enabled = testViewer || signedPlaybackEnabled(flag)
	if (!enabled || openLesson || !signedPlaybackId) return unsigned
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
	const ttlSeconds = testViewer
		? SIGNED_PLAYBACK_TEST_TTL_SECONDS
		: SIGNED_PLAYBACK_TTL_SECONDS
	const start = performance.now()
	try {
		const tokens = mint({
			playbackId: signedPlaybackId,
			keyId,
			privateKey,
			thumbnailTime,
			ttlSeconds,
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
				assetId,
				publicPlaybackId,
				expiresAt: now + ttlSeconds,
				ttlSeconds,
			},
		}
	} catch {
		// Never log the exception: crypto errors can contain key material.
		return fallback('mint_failed')
	}
}
