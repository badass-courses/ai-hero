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
/** The server said no while the pass still works: ask again after this. */
export const REFUSED_RETRY_MS = 60_000
/**
 * Two failures to get a working pass inside this window end signing for this
 * viewing. So do two failures to load a pass that Mux had not refused.
 */
export const FAILURE_WINDOW_MS = 5 * 60_000
/** Waits between tries at the public id. The last one repeats. */
export const PUBLIC_RETRY_MS = [1000, 2000, 5000, 10_000, 30_000]
/** A reload that shows nothing for this long has failed. */
export const LOAD_TIMEOUT_MS = 30_000
/**
 * Some machines say they are offline when they are not. With the picture
 * stopped, try anyway after this.
 */
export const OFFLINE_DOUBT_MS = 30_000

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
 * when it is next played or moved.
 *
 * A reload that fails is tried again with the same pass. When signing cannot be
 * kept going, the public id takes over, and is tried for as long as it takes.
 */
export function createSignedPassKeeper({
	initial,
	renew,
	needsVideo,
	hasPicture,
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
	/** Playing, meant to be playing, or seeking to a part that has yet to load. */
	needsVideo: () => boolean
	/** Something has loaded at the place the viewer is. */
	hasPicture: () => boolean
	/**
	 * Hand this playback to the player. It will reload the video. `again` means
	 * the player has it already, and it failed to load.
	 */
	apply: (playback: LessonPlayback, again: boolean) => void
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
	/** Times in a row the server has said no. */
	let refusals = 0
	let disposed = false
	let renewal: object | null = null
	let retryAt = 0
	let passFailures: number[] = []
	let loadFailures: number[] = []
	/** `current` failed to load: when to load it again. */
	let reloadAt = Infinity
	/** `current` was just handed over: when to call that load a failure. */
	let loadBy = Infinity
	let publicTries = 0
	let publicFailedAt = -Infinity
	let offlineSince = Infinity
	let timer: ReturnType<typeof setTimeout> | undefined

	const signed = () => Boolean(current.playback.signed)
	const works = () => !broken && now() < current.expiresAt

	function evaluate(): void {
		clearTimeout(timer)
		if (disposed || refused) return
		const time = now()
		const stopped = broken || reloadAt < Infinity
		offlineSince = online() ? Infinity : Math.min(offlineSince, time)
		const doubtAt = stopped ? offlineSince + OFFLINE_DOUBT_MS : Infinity
		const reachable = offlineSince === Infinity || time >= doubtAt

		if (time >= loadBy) {
			loadBy = Infinity
			if (needsVideo() && !hasPicture()) return loadFailed()
		}
		if (held && held.expiresAt <= time) held = null
		if (reachable) {
			if (
				held &&
				(broken || (needsVideo() && time >= current.expiresAt - SWAP_LEAD_MS))
			)
				return swap(held)
			if (time >= reloadAt) return hand(true)
		}

		const due =
			signed() && (broken || time >= (held ?? current).renewAt) && !renewal
		if (due && reachable && time >= retryAt) startRenewal(time)

		// Next time anything could change. Coming back online, a play and the
		// tab showing again call in by themselves.
		const next = [
			loadBy,
			reloadAt,
			doubtAt,
			held ? current.expiresAt - SWAP_LEAD_MS : Infinity,
			renewal ? Infinity : due ? retryAt : (held ?? current).renewAt,
		].filter((at) => at > time && at < Infinity)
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
					if (result.status === 'refused') return saidNo()
					refusals = 0
					held = toPass(result.playback, now(), true)
					evaluate()
				}),
			failed,
		)
	}

	/**
	 * One "no" never stops a video. While the pass works it plays on and we keep
	 * asking; once it does not, a second "no" in a row hands over to the page.
	 */
	function saidNo() {
		const time = now()
		refusals++
		if (works()) retryAt = Math.min(time + REFUSED_RETRY_MS, current.expiresAt)
		else if (refusals < 2) retryAt = time + BROKEN_RETRY_MS
		else {
			refused = true
			return onRefused()
		}
		evaluate()
	}

	/** Give `current` to the player. */
	function hand(again: boolean) {
		broken = false
		reloadAt = Infinity
		loadBy = now() + LOAD_TIMEOUT_MS
		apply(current.playback, again)
		evaluate()
	}

	function swap(next: Pass) {
		const samePass =
			next.playback.muxPlaybackId === current.playback.muxPlaybackId &&
			next.playback.tokens?.playback === current.playback.tokens?.playback
		held = null
		current = next
		// Two passes minted in one second are the same string. Mux Player would
		// not reload, so the refusal we already have is the answer.
		if (samePass) return fail('pass_refused')
		hand(false)
	}

	const withNow = (times: number[]) => [
		...times.filter((at) => now() - at < FAILURE_WINDOW_MS),
		now(),
	]

	/** There is no working pass to be had, for now. */
	function fail(reason: 'renewal_failed' | 'pass_refused') {
		passFailures = withNow(passFailures)
		retryAt = now() + (broken ? BROKEN_RETRY_MS : IDLE_RETRY_MS)
		if (passFailures.length >= 2) giveUp(reason)
		evaluate()
	}

	/** Hold the public id. It is used by the same rules as a new pass. */
	function giveUp(reason: GiveUpReason) {
		if (!current.playback.signed) return
		const { publicPlaybackId } = current.playback.signed
		held = toPass({ muxPlaybackId: publicPlaybackId }, now(), true)
		gaveUp(reason)
	}

	/** Mux turned the current pass down, or it has run out. */
	function passRefused() {
		if (broken || refused) return
		broken = true
		loadBy = Infinity
		reloadAt = Infinity
		retryAt = 0
		// An old pass is meant to be refused. A new one is a failure of ours,
		// unless its replacement is already here to try.
		if (held || now() >= current.expiresAt) evaluate()
		else fail('pass_refused')
	}

	/** The current playback did not load, and Mux did not say why. */
	function loadFailed(): void {
		if (broken || refused || reloadAt < Infinity) return
		loadBy = Infinity
		if (!signed()) {
			if (now() - publicFailedAt > FAILURE_WINDOW_MS) publicTries = 0
			publicFailedAt = now()
			reloadAt = now() + PUBLIC_RETRY_MS[publicTries]!
			publicTries = Math.min(publicTries + 1, PUBLIC_RETRY_MS.length - 1)
			return evaluate()
		}
		if (now() >= current.expiresAt) return passRefused()
		loadFailures = withNow(loadFailures)
		if (loadFailures.length >= 2) {
			broken = true
			giveUp('reload_failed')
		} else reloadAt = now() + BROKEN_RETRY_MS
		evaluate()
	}

	evaluate()

	return {
		/** Call when time may have jumped, and on seek. */
		check: evaluate,
		/** The viewer pressed play, or the connection is back: do not wait. */
		hurry() {
			if (reloadAt < Infinity) reloadAt = now()
			evaluate()
		},
		/** The page would not play this for the viewer. */
		isRefused: () => refused,
		/**
		 * The player stopped with an error. True when this is being put right
		 * here, so the player need not show it.
		 */
		failed({ refusal }: { refusal: boolean }) {
			if (disposed) return false
			if (refusal && signed()) passRefused()
			else loadFailed()
			return signed() || publicTries < 3
		},
		/** The page rendered again and brought its own playback for this video. */
		offer(playback: LessonPlayback) {
			if (disposed || !signed()) return
			if (
				playback.tokens &&
				(playback.tokens.playback === current.playback.tokens?.playback ||
					playback.tokens.playback === held?.playback.tokens?.playback)
			)
				return
			refused = false
			refusals = 0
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
