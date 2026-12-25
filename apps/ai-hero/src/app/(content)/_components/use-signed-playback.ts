'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import type {
	LessonPlayback,
	SignedPlaybackDetails,
} from '@/lib/signed-playback'
import {
	reportSignedPlayback,
	type SignedPlaybackEvent,
} from '@/lib/signed-playback-events'
import { api } from '@/trpc/react'
import type { MuxPlayerRefAttributes } from '@mux/mux-player-react'

import {
	createSignedPassKeeper,
	type SignedPassKeeper,
} from './signed-pass-keeper'

/** The page's signed playback, plus the lesson URL a renewal asks about. */
export type SignedLessonDetails = SignedPlaybackDetails & {
	lessonSlug: string
	isSolution: boolean
}

/** What `<mux-player>` takes, for this viewer. */
type PlayerPlayback = {
	muxPlaybackId: string
	tokens?: { playback: string; thumbnail: string; storyboard: string }
}

type PlayerError = {
	code?: number
	muxCode?: number
	data?: { status?: number; response?: { code?: number } }
}

/** Mux will not play this for this pass, however often it is asked. */
const REFUSALS = new Set([400, 401, 403, 404, 410])

/** Mux's codes for a pass that is missing, malformed, expired or wrong. */
const isTokenError = (muxCode = 0) =>
	muxCode >= 2_403_000 && muxCode < 2_404_000

/** After the connection comes back, how long the picture has to follow. */
const RECONNECT_GRACE_MS = 5000
/** How long Mux Player has to explain an error the browser has raised. */
const EXPLAIN_MS = 3000

/**
 * What the player should play now: the page's own playback, until a signed
 * pass needs replacing or fails to load. Unsigned playback passes straight through and nothing
 * here runs.
 */
export function useSignedPlayback({
	playerRef,
	resourceId,
	moduleSlug,
	muxPlaybackId,
	tokens,
	signed,
	allow480p,
	reloading,
	pausedByError,
	onSwap,
}: {
	playerRef: React.RefObject<MuxPlayerRefAttributes | null>
	/** The lesson or solution on the page. */
	resourceId: string
	moduleSlug?: string
	muxPlaybackId: string
	tokens?: LessonPlayback['tokens']
	signed?: SignedLessonDetails
	/** The viewer's own choice. A pass carries the limit, so it picks the pass. */
	allow480p: boolean
	/** A reload that has not finished, and whether it will play when it has. */
	reloading: React.RefObject<{ play: boolean } | null>
	/** The player paused itself when it broke. The viewer did not. */
	pausedByError: React.RefObject<boolean>
	/** The same video is about to reload. Remember where it was. */
	onSwap: () => void
}): PlayerPlayback {
	const { client } = api.useUtils()
	const router = useRouter()

	// One video on one lesson, however it is signed. A page that renders again
	// brings new tokens for the same video; those must not reload it.
	const key = `${resourceId}:${signed?.publicPlaybackId ?? muxPlaybackId}`
	const fromPage: LessonPlayback = { muxPlaybackId, tokens, signed }
	const [playing, setPlaying] = React.useState({
		key,
		playback: fromPage,
		allow480p,
		/** How the player has to be told, since the id may not change. */
		reload: null as 'new pass' | 'same pass' | null,
	})
	const active = playing.key === key ? playing.playback : fromPage
	if (playing.key !== key)
		setPlaying({ key, playback: fromPage, allow480p, reload: null })
	const floor = playing.key === key ? playing.allow480p : allow480p
	const tokensNow = active.tokens
	const playerTokens = React.useMemo(
		() =>
			tokensNow && {
				playback: floor ? tokensNow.playbackAllowing480p : tokensNow.playback,
				thumbnail: tokensNow.thumbnail,
				storyboard: tokensNow.storyboard,
			},
		[floor, tokensNow],
	)

	const keeperRef = React.useRef<SignedPassKeeper | null>(null)
	const startKeeper = React.useEffectEvent(() => {
		const player = playerRef.current
		if (!active.signed || !signed || !moduleSlug || !player) return
		const { assetId, lessonSlug, isSolution } = signed

		// A video that stays down fails over and over. Say each thing once until
		// it has played again.
		const told = new Set<string>()
		const report = (event: SignedPlaybackEvent) => {
			const what = JSON.stringify(event)
			if (told.has(what)) return
			told.add(what)
			reportSignedPlayback(event)
		}
		const onPlaying = () => told.clear()
		const needsVideo = () =>
			(!player.paused && !player.ended) ||
			pausedByError.current ||
			Boolean(reloading.current?.play) ||
			// `<mux-player>` has no `seeking` of its own.
			Boolean(player.media?.seeking)

		let unexplained: ReturnType<typeof setTimeout> | undefined
		const keeper = createSignedPassKeeper({
			initial: active,
			renew: (reason) =>
				client.lessonPlayback.renew.mutate({
					moduleSlug,
					lessonSlug,
					isSolution,
					reason,
				}),
			needsVideo,
			hasPicture: () => player.readyState >= 2,
			apply: (playback, again) => {
				clearTimeout(unexplained)
				onSwap()
				setPlaying((was) => ({
					key,
					playback,
					allow480p: was.allow480p,
					reload: again ? 'same pass' : 'new pass',
				}))
			},
			// The page runs the same check and knows what to show instead.
			refused: () => {
				player.pause()
				router.refresh()
			},
			gaveUp: (reason) =>
				report({
					event: 'fallback',
					assetId,
					reason,
				}),
			online: () => navigator.onLine !== false,
		})
		keeperRef.current = keeper

		const check = () => keeper.check()
		/** The tab or the connection is back. */
		const onBack = () => {
			if (needsVideo() && document.visibilityState !== 'hidden') keeper.hurry()
			else keeper.check()
		}
		const onPlay = () => {
			if (keeper.isRefused()) {
				player.pause()
				router.refresh()
				return
			}
			keeper.hurry()
			afterReconnecting()
		}
		// A broken video may never get to `play`, so listen to the wish for it:
		// the player's own button sends an event, and ours, the keys, the end card
		// and the transcript call `play()`.
		const onWantsPlay = () => {
			if (reloading.current) reloading.current.play = true
			// A first load that failed has no reload yet to remember this.
			else if (player.media?.error) pausedByError.current = true
			if (keeper.isRefused()) router.refresh()
			else keeper.hurry()
		}
		const play = player.play
		player.play = () => {
			if (player.media?.error) onWantsPlay()
			return play.call(player)
		}
		// A video that ran dry offline is given up on without an error event.
		let wentOffline = false
		let grace: ReturnType<typeof setTimeout> | undefined
		const onOffline = () => {
			wentOffline = true
		}
		const afterReconnecting = () => {
			clearTimeout(grace)
			if (!wentOffline || navigator.onLine === false) return
			grace = setTimeout(() => {
				const waiting = Boolean(reloading.current?.play) || !player.paused
				if (!waiting) return // Look again on the next play.
				wentOffline = false
				if (!player.ended && player.readyState < 3)
					keeper.failed({ refusal: false })
			}, RECONNECT_GRACE_MS)
		}
		const onOnline = () => {
			onBack()
			afterReconnecting()
		}
		let last: { error: PlayerError; recovering: boolean } | undefined
		const onError = (event: Event) => {
			// Mux's error object, which the player's types leave out.
			const { error } = player.media as unknown as {
				error?: PlayerError | null
			}
			clearTimeout(unexplained)
			// The browser's own player reports first and Mux's reason follows, but
			// not always: Safari can fail without saying anything more.
			if (!error) {
				unexplained = setTimeout(() => {
					if (player.readyState < 3) keeper.failed({ refusal: false })
				}, EXPLAIN_MS)
				return
			}
			// The built-in player reports one failure twice, and by the second time
			// the next pass may be in.
			if (last?.error === error) {
				if (last.recovering) event.stopImmediatePropagation()
				return
			}
			const status = error.data?.response?.code ?? error.data?.status ?? 0
			const recovering = keeper.failed({
				refusal: REFUSALS.has(status) || isTokenError(error.muxCode),
			})
			last = { error, recovering }
			report({
				event: 'player_error',
				assetId,
				code: error.code ?? 0,
				muxCode: error.muxCode ?? 0,
				status,
			})
			// Capture phase, so this runs before Mux Player opens its error dialog
			// over a video that is about to carry on.
			if (recovering) event.stopImmediatePropagation()
		}
		player.addEventListener('play', onPlay)
		player.addEventListener('mediaplayrequest', onWantsPlay)
		const onLoaded = () => keeper.loaded()
		player.addEventListener('loadeddata', onLoaded)
		player.addEventListener('playing', onPlaying)
		player.addEventListener('seeking', check)
		player.addEventListener('error', onError, { capture: true })
		document.addEventListener('visibilitychange', onBack)
		window.addEventListener('pageshow', onBack)
		window.addEventListener('online', onOnline)
		window.addEventListener('offline', onOffline)
		return () => {
			keeper.dispose()
			keeperRef.current = null
			clearTimeout(grace)
			clearTimeout(unexplained)
			player.removeEventListener('play', onPlay)
			player.removeEventListener('mediaplayrequest', onWantsPlay)
			player.play = play
			player.removeEventListener('loadeddata', onLoaded)
			player.removeEventListener('playing', onPlaying)
			player.removeEventListener('seeking', check)
			player.removeEventListener('error', onError, { capture: true })
			document.removeEventListener('visibilitychange', onBack)
			window.removeEventListener('pageshow', onBack)
			window.removeEventListener('online', onOnline)
			window.removeEventListener('offline', onOffline)
		}
	})
	React.useEffect(() => startKeeper(), [key])

	// `<mux-player>` stores new `tokens` but reads them only when an attribute is
	// set. With the same playback id nothing sets one, so set it again. Runs
	// after Mux's own effect has stored the tokens. The same pass again changes
	// nothing Mux Player can see, so take the id away first; that also closes an
	// error it was showing.
	React.useEffect(() => {
		const player = playerRef.current
		if (!player || !playing.reload) return
		if (playing.reload === 'same pass') player.removeAttribute('playback-id')
		else if (!playing.playback.tokens) return
		player.setAttribute('playback-id', playing.playback.muxPlaybackId)
	}, [playerRef, playing])

	const changeFloor = React.useEffectEvent(() => {
		if (playing.key !== key || playing.allow480p === allow480p) return
		if (!playing.playback.tokens) return
		onSwap()
		setPlaying({ ...playing, allow480p, reload: 'new pass' })
	})
	React.useEffect(() => changeFloor(), [allow480p])

	const offer = React.useEffectEvent(() => keeperRef.current?.offer(fromPage))
	const pass = tokens?.playback
	React.useEffect(() => offer(), [key, muxPlaybackId, pass])

	return { muxPlaybackId: active.muxPlaybackId, tokens: playerTokens }
}
