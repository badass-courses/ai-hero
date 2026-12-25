import { z } from 'zod'

/** Why the player asked for a new pass. Logged with each renewal. */
export const RENEWAL_REASONS = [
	'before_expiry',
	'after_sleep',
	'player_error',
] as const
export type RenewalReason = (typeof RENEWAL_REASONS)[number]

/** Why a signed player went to the public id in the browser. */
export const GIVE_UP_REASONS = [
	'renewal_failed',
	'pass_refused',
	'reload_failed',
] as const
export type GiveUpReason = (typeof GIVE_UP_REASONS)[number]

/** Mux's ids are one long run of letters and digits. */
const muxAssetId = z.string().regex(/^[A-Za-z0-9]{32,64}$/)

/**
 * What only the browser can see. Fixed words and numbers plus the Mux asset
 * id: no viewer, no playback id, no token, no free text.
 */
export const signedPlaybackEventSchema = z.discriminatedUnion('event', [
	z
		.object({
			event: z.literal('fallback'),
			assetId: muxAssetId,
			reason: z.enum(GIVE_UP_REASONS),
		})
		.strict(),
	z
		.object({
			event: z.literal('player_error'),
			assetId: muxAssetId,
			/** MediaError code. */
			code: z.number().int().min(0).max(999),
			/** Mux's own error code, 0 when it gave none. */
			muxCode: z.number().int().min(0).max(9_999_999),
			/** HTTP status of the refused request, 0 when there was none. */
			status: z.number().int().min(0).max(599),
		})
		.strict(),
])
export type SignedPlaybackEvent = z.infer<typeof signedPlaybackEventSchema>

const ENDPOINT = '/api/telemetry/signed-playback'

/** Fire and forget: a lost count must never touch playback. */
export function reportSignedPlayback(event: SignedPlaybackEvent) {
	try {
		const body = JSON.stringify(event)
		if (
			navigator.sendBeacon?.(
				ENDPOINT,
				new Blob([body], { type: 'application/json' }),
			)
		)
			return
		void fetch(ENDPOINT, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body,
			keepalive: true,
		}).catch(() => {})
	} catch {}
}
