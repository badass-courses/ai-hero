import type { LessonPlayback } from '@/lib/signed-playback'
import type { GiveUpReason, RenewalReason } from '@/lib/signed-playback-events'

/** Renew this long before a pass ends, or halfway through a short one. */
export const RENEW_LEAD_MS = 10 * 60_000
/** A playing video changes pass this close to the end of the old one. */
export const SWAP_LEAD_MS = 20_000
export const RENEW_TIMEOUT_MS = 10_000
/** Waits after a failure: with the picture stopped, and with it still fine. */
export const BROKEN_RETRY_MS = 1000
export const IDLE_RETRY_MS = 30_000
/** Two failures inside this window end signing for this viewing. */
export const FAILURE_WINDOW_MS = 5 * 60_000

type Pass = { playback: LessonPlayback; expiresAt: number; renewAt: number }

function toPass(playback: LessonPlayback, now: number, fresh: boolean): Pass {
	if (!playback.signed)
		return { playback, expiresAt: Infinity, renewAt: Infinity }
	// Our own clock plus the lifetime survives a viewer's wrong clock. A page can
	// also be replayed from the router cache hours later, so for a page's pass
	// the server's expiry counts too.
	const ours = now + playback.signed.ttlSeconds * 1000
	const expiresAt = fresh
		? ours
		: Math.min(ours, playback.signed.expiresAt * 1000)
	const left = Math.max(0, expiresAt - now)
	return {
		playback,
		expiresAt,
		renewAt: expiresAt - Math.min(RENEW_LEAD_MS, left / 2),
	}
}

export type SignedPassKeeper = ReturnType<typeof createSignedPassKeeper>

/**
 * Keeps one signed video playable for as long as its page is open.
 *
 * It fetches a new pass early but holds it. Handing Mux Player a new pass
 * reloads the video, so that happens only when Mux refused the old one, or
 * when a playing video is about to outlive it. A paused video changes pass
 * when it is next played or moved. When signing cannot be kept going, the public id
 * takes the held place and is used by the same rules.
 */
export function createSignedPassKeeper({
	initial,
	renew,
	needsVideo,
	apply,
	refused: onRefused,
	gaveUp,
	now = Date.now,
	online = () => true,
}: {
	initial: LessonPlayback
	renew: (
		reason: RenewalReason,
	) => Promise<
		{ status: 'ok'; playback: LessonPlayback } | { status: 'refused' }
	>
	/** Playing, or seeking to a part that has yet to load. */
	needsVideo: () => boolean
	/** Hand this playback to the player. It will reload the video. */
	apply: (playback: LessonPlayback) => void
	/** The server says this viewer may not watch. The page decides what shows. */
	refused: () => void
	gaveUp: (reason: GiveUpReason) => void
	now?: () => number
	online?: () => boolean
}) {
	let current = toPass(initial, now(), false)
	let held: Pass | null = null
	/** Mux refused `current`: the picture has stopped, or never started. */
	let broken = false
	let refused = false
	let disposed = false
	let renewal: object | null = null
	let retryAt = 0
	let failures: number[] = []
	let timer: ReturnType<typeof setTimeout> | undefined

	const settled = () => disposed || !current.playback.signed

	function evaluate() {
		clearTimeout(timer)
		if (settled() || refused) return
		const time = now()
		if (held && held.expiresAt <= time) held = null

		if (
			held &&
			(broken || (needsVideo() && time >= current.expiresAt - SWAP_LEAD_MS))
		)
			return swap(held)

		const due = broken || time >= (held ?? current).renewAt
		if (due && !renewal && time >= retryAt && online()) startRenewal(time)

		// Next time anything could change. Coming back online, a play and the
		// tab showing again call in by themselves.
		const next = [
			held && current.expiresAt - SWAP_LEAD_MS,
			renewal ? null : due ? retryAt : (held ?? current).renewAt,
		].filter((at): at is number => at !== null && at > time && at < Infinity)
		if (next.length) timer = setTimeout(evaluate, Math.min(...next) - time)
	}

	function startRenewal(time: number) {
		const mine = (renewal = {})
		const settle = (then: () => void) => {
			if (renewal !== mine || disposed) return
			clearTimeout(timeout)
			renewal = null
			then()
		}
		const failed = () => settle(() => fail('renewal_failed'))
		// A request that hangs must not leave a stopped picture waiting on it.
		const timeout = setTimeout(failed, RENEW_TIMEOUT_MS)
		renew(
			time >= current.expiresAt
				? 'after_sleep'
				: broken
					? 'player_error'
					: 'before_expiry',
		).then(
			(result) =>
				settle(() => {
					if (result.status === 'refused') {
						refused = true
						return onRefused()
					}
					held = toPass(result.playback, now(), true)
					evaluate()
				}),
			failed,
		)
	}

	function swap(next: Pass) {
		const samePass =
			next.playback.tokens?.playback === current.playback.tokens?.playback
		held = null
		current = next
		// Two passes minted in one second are the same string. Mux Player would
		// not reload, so the refusal we already have is the answer.
		if (samePass) return fail('pass_refused')
		broken = false
		apply(next.playback)
		evaluate()
	}

	function fail(reason: GiveUpReason) {
		const time = now()
		failures = failures.filter((at) => time - at < FAILURE_WINDOW_MS)
		failures.push(time)
		retryAt = time + (broken ? BROKEN_RETRY_MS : IDLE_RETRY_MS)
		if (failures.length >= 2 && current.playback.signed) {
			held = toPass(
				{ muxPlaybackId: current.playback.signed.publicPlaybackId },
				time,
				true,
			)
			gaveUp(reason)
		}
		evaluate()
	}

	evaluate()

	return {
		/** Call when time may have jumped, on play or seek, and once online again. */
		check: evaluate,
		/** The video has outlived its pass, so any error can be its doing. */
		expired: () => !settled() && now() >= current.expiresAt,
		/** The page would not play this for the viewer. */
		isRefused: () => refused,
		/**
		 * Mux turned the current pass down. True when this will be put right
		 * here, so the player need not show an error.
		 */
		passRefused() {
			if (settled()) return false
			if (broken || refused) return true
			broken = true
			retryAt = 0
			// An old pass is meant to be refused. A new one is a failure of ours,
			// unless its replacement is already here to try.
			if (held || now() >= current.expiresAt) evaluate()
			else fail('pass_refused')
			return true
		},
		/** The page rendered again and brought its own playback for this video. */
		offer(playback: LessonPlayback) {
			if (settled()) return
			if (
				playback.tokens &&
				(playback.tokens.playback === current.playback.tokens?.playback ||
					playback.tokens.playback === held?.playback.tokens?.playback)
			)
				return
			refused = false
			const pass = toPass(playback, now(), false)
			if (pass.expiresAt > (held ?? current).expiresAt) held = pass
			evaluate()
		},
		dispose() {
			disposed = true
			clearTimeout(timer)
		},
	}
}
