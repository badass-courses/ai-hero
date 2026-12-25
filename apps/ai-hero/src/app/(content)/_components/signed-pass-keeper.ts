import type { LessonPlayback } from '@/lib/signed-playback'
import type { GiveUpReason, RenewalReason } from '@/lib/signed-playback-events'

/** Renew this long before a pass ends, or halfway through a short one. */
export const RENEW_LEAD_MS = 10 * 60_000
/** A playing video changes pass this close to the end of the old one. */
export const SWAP_LEAD_MS = 20_000
export const RENEW_TIMEOUT_MS = 10_000
/** Waits after a failed renewal: with the picture stopped, and still fine. */
export const BROKEN_RETRY_MS = 1000
export const IDLE_RETRY_MS = 30_000
/** The server said no while the pass still works: ask again after this. */
export const REFUSED_RETRY_MS = 60_000
/**
 * A video that ran this long before it failed had recovered. Without that in
 * between, two passes that Mux refused, or two loads that failed, mean passes
 * are not working.
 */
export const RECOVERED_MS = 5 * 60_000
/** A stopped video is tried after this wait, and then twice as long each time. */
export const FIRST_RETRY_MS = 1000
export const LAST_RETRY_MS = 10 * 60_000
/** This many waits happen without an error on screen, and while paused too. */
export const QUIET_RETRIES = 2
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

const publicIdOf = ({ signed, muxPlaybackId }: LessonPlayback) =>
	signed?.publicPlaybackId ?? muxPlaybackId
const isSame = (a: LessonPlayback, b: LessonPlayback) =>
	a.muxPlaybackId === b.muxPlaybackId &&
	a.tokens?.playback === b.tokens?.playback

export type SignedPassKeeper = ReturnType<typeof createSignedPassKeeper>

/**
 * Keeps one signed video playable for as long as its page is open.
 *
 * It fetches a new pass early but holds it. Handing Mux Player a new pass
 * reloads the video, so that happens only when the old one stopped working, or
 * when a playing video is about to outlive it. A paused video changes pass
 * when it is next played or moved.
 *
 * When a video stops, the same pass gets one more try. After that the server is
 * asked every time before anything is loaded:
 * - "no", twice in a row: the video stops and the page decides what shows;
 * - "yes": a new pass, or the public id if passes keep failing;
 * - no answer, twice in a row: the public id.
 * The public id gets the same treatment when it fails, so a viewer goes back to
 * a pass if that is what works.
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
	/** A signed video goes on with the public id. */
	gaveUp: (reason: GiveUpReason) => void
	now?: () => number
	online?: () => boolean
}) {
	let current = toPass(initial, now(), false)
	let currentSince = now()
	let publicPlaybackId = publicIdOf(initial)
	let held: Pass | null = null
	let refused = false
	let disposed = false
	let offlineSince = Infinity
	let timer: ReturnType<typeof setTimeout> | undefined

	// Asking the server.
	let asking: object | null = null
	/** With the picture fine: when to ask again after a failure or a "no". */
	let askAgainAt = 0
	/** Times in a row the server has said no, and has not answered. */
	let refusals = 0
	let unanswered = 0

	// A stopped video.
	let stopped = false
	let tryAt = Infinity
	/** The next try is the same pass once more, without asking. */
	let sameAgain = false
	/** The viewer did something: make the next try even if nothing plays. */
	let hurried = false
	/** They did it during a try. If that one fails, the next comes soon. */
	let hurryNext = false
	let waits = 0
	/** One of each can happen to a pass that is fine, so count them apart. */
	let failures = { refused: 0, load: 0 }
	/** Why passes are not worth another try right now. */
	let passesFail: GiveUpReason | null = null
	/** `current` was handed over and has shown nothing yet. */
	let loading = false
	/** When to call that load a failure. Only while someone wants the video. */
	let loadBy = Infinity

	const signed = () => Boolean(current.playback.signed)
	const works = () => !stopped && now() < current.expiresAt
	/** From here a playing video needs its next pass. */
	const swapAt = () => current.expiresAt - SWAP_LEAD_MS

	function evaluate(): void {
		clearTimeout(timer)
		if (disposed || refused) return
		const time = now()
		offlineSince = online() ? Infinity : Math.min(offlineSince, time)
		const doubtAt = stopped ? offlineSince + OFFLINE_DOUBT_MS : Infinity
		const reachable = offlineSince === Infinity || time >= doubtAt

		// The old picture stays up until the player starts on the new load, so
		// only the player's word (`loaded`) or a picture at the end counts.
		if (time >= loadBy && hasPicture()) loading = false
		// A paused video may load nothing until it is played, so the time to load
		// starts, or starts again, when somebody wants it.
		if (!loading || !needsVideo()) loadBy = Infinity
		else if (time >= loadBy) return stop(false)
		else if (loadBy === Infinity) loadBy = time + LOAD_TIMEOUT_MS
		if (held && held.expiresAt <= time) held = null

		// Later tries are for someone who is waiting for the picture.
		const wanted = waits <= QUIET_RETRIES || hurried || needsVideo()
		if (stopped) {
			if (reachable && wanted && time >= tryAt && !asking) {
				if (held) return hand(held)
				if (sameAgain) return hand(current)
				ask(time)
			}
		} else if (reachable) {
			if (held && time >= swapAt() && needsVideo()) return hand(held)
			if (time >= (held ?? current).renewAt && time >= askAgainAt && !asking)
				ask(time)
		}

		// Next time anything could change. Coming back online, a play and the
		// tab showing again call in by themselves.
		const next = [
			loadBy,
			doubtAt,
			...(stopped
				? [wanted ? tryAt : Infinity]
				: [
						held ? swapAt() : Infinity,
						Math.max((held ?? current).renewAt, askAgainAt),
					]),
		].filter((at) => at > time && at < Infinity)
		if (next.length) timer = setTimeout(evaluate, Math.min(...next) - time)
	}

	function ask(time: number) {
		const mine = (asking = {})
		const settle = (then: () => void) => {
			if (asking !== mine || disposed || refused) return
			clearTimeout(timeout)
			asking = null
			then()
			evaluate()
		}
		const failed = () => settle(noAnswer)
		// A request that hangs must not leave a stopped picture waiting on it.
		const timeout = setTimeout(failed, RENEW_TIMEOUT_MS)
		renew(
			time >= current.expiresAt
				? 'after_sleep'
				: stopped
					? 'player_error'
					: 'before_expiry',
		).then(
			(result) =>
				settle(() =>
					result.status === 'refused' ? saidNo() : saidYes(result.playback),
				),
			failed,
		)
	}

	function saidYes(playback: LessonPlayback) {
		refusals = 0
		unanswered = 0
		publicPlaybackId = publicIdOf(playback)
		const next = toPass(playback, now(), true)
		if (!stopped) held = next
		// Two passes minted in one second are the same string. Mux Player would
		// not reload, so the failure we already have is the answer.
		else if (passesFail || isSame(playback, current.playback))
			playPublicId(passesFail ?? 'pass_refused')
		else hand(next)
	}

	/**
	 * One "no" never stops a video. While the pass works it plays on and we keep
	 * asking; once it does not, a second "no" in a row hands over to the page.
	 */
	function saidNo() {
		const time = now()
		refusals++
		unanswered = 0
		if (works())
			askAgainAt = Math.min(time + REFUSED_RETRY_MS, current.expiresAt)
		else if (refusals >= 2) refuse()
		else askAgainAt = tryAt = time + BROKEN_RETRY_MS
	}

	function noAnswer() {
		const time = now()
		unanswered++
		const late = time >= swapAt()
		if (!stopped && !(late && needsVideo())) {
			askAgainAt = time + IDLE_RETRY_MS * 2 ** Math.min(unanswered - 1, 10)
			// Whatever the wait, find out before the pass ends.
			if (!late) askAgainAt = Math.min(askAgainAt, swapAt())
			return
		}
		if (passesFail || unanswered >= 2) {
			if (!refusals) return playPublicId(passesFail ?? 'renewal_failed')
			// The last clear answer was "no". That is not ours to overrule, and the
			// page will play the video if it was wrong.
			if (!works()) return refuse()
		}
		askAgainAt = tryAt = time + BROKEN_RETRY_MS
	}

	function refuse() {
		refused = true
		onRefused()
	}

	function playPublicId(reason: GiveUpReason) {
		if (signed()) gaveUp(reason)
		hand(toPass({ muxPlaybackId: publicPlaybackId }, now(), true))
	}

	/** Give this to the player. */
	function hand(next: Pass) {
		const again = isSame(next.playback, current.playback)
		if (next === held) held = null
		current = next
		currentSince = now()
		stopped = false
		hurried = false
		passesFail = null
		tryAt = Infinity
		askAgainAt = 0
		loadBy = Infinity
		apply(next.playback, again)
		loading = true
		evaluate()
	}

	/** `current` has no picture to give. */
	function stop(refusal: boolean) {
		if (stopped || refused) return
		const time = now()
		stopped = true
		sameAgain = false
		loading = false
		loadBy = Infinity
		tryAt = time
		if (time - currentSince > RECOVERED_MS) {
			waits = 0
			failures = { refused: 0, load: 0 }
		}
		const slower = () =>
			time + Math.min(FIRST_RETRY_MS * 2 ** waits++, LAST_RETRY_MS)
		if (!signed()) {
			failures = { refused: 0, load: 0 }
			tryAt = slower()
		} else if (
			// An old pass is meant to be refused. A new one is a failure of ours,
			// unless its replacement is already here to try.
			time < current.expiresAt &&
			!(refusal && held)
		) {
			if (++failures[refusal ? 'refused' : 'load'] >= 2) {
				passesFail = refusal ? 'pass_refused' : 'reload_failed'
				held = null
			} else {
				sameAgain = !refusal
				tryAt = slower()
			}
		}
		if (hurryNext) {
			hurryNext = false
			hurried = true
			tryAt = Math.min(tryAt, time + FIRST_RETRY_MS)
		}
		evaluate()
	}

	evaluate()

	return {
		/** Call when time may have jumped, and on seek. */
		check: evaluate,
		/** The viewer pressed play, or is waiting and the connection is back. */
		hurry() {
			if (stopped) {
				hurried = true
				tryAt = Math.min(tryAt, now())
			} else hurryNext = loading
			askAgainAt = 0
			evaluate()
		},
		/** What was handed over has shown its first picture. */
		loaded() {
			loading = false
			hurryNext = false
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
			stop(refusal)
			return waits <= QUIET_RETRIES
		},
		/** The page rendered again and brought its own playback for this video. */
		offer(playback: LessonPlayback) {
			if (disposed) return
			// After a refusal the same playback is news too: it is a yes.
			const known = [current, held].some(
				(pass) => pass && isSame(playback, pass.playback),
			)
			if (known && !refused) return
			const pass = toPass(playback, now(), false)
			if (!refused && pass.expiresAt <= (held ?? current).expiresAt) return
			// The page has just checked that this viewer may watch.
			if (refused) {
				refused = false
				tryAt = now()
			}
			refusals = 0
			publicPlaybackId = publicIdOf(playback)
			held = pass
			evaluate()
		},
		dispose() {
			disposed = true
			clearTimeout(timer)
		},
	}
}
