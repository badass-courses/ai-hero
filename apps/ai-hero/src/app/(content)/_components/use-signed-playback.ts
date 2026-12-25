'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import type {
	LessonPlayback,
	SignedPlaybackDetails,
} from '@/lib/signed-playback'
import { reportSignedPlayback } from '@/lib/signed-playback-events'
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

type PlayerError = {
	code?: number
	muxCode?: number
	data?: { status?: number; response?: { code?: number } }
}

/** Mux's codes for a pass that is missing, malformed, expired or wrong. */
const isTokenError = (muxCode = 0) =>
	muxCode >= 2_403_000 && muxCode < 2_404_000

/**
 * What the player should play now: the page's own playback, until a signed
 * pass needs replacing. Unsigned playback passes straight through and nothing
 * here runs.
 */
export function useSignedPlayback({
	playerRef,
	resourceId,
	moduleSlug,
	muxPlaybackId,
	tokens,
	signed,
	onSwap,
}: {
	playerRef: React.RefObject<MuxPlayerRefAttributes | null>
	/** The lesson or solution on the page. */
	resourceId: string
	moduleSlug?: string
	muxPlaybackId: string
	tokens?: LessonPlayback['tokens']
	signed?: SignedLessonDetails
	/** The same video is about to reload. Remember where it was. */
	onSwap: () => void
}): Pick<LessonPlayback, 'muxPlaybackId' | 'tokens'> {
	const { client } = api.useUtils()
	const router = useRouter()

	// One video on one lesson, however it is signed. A page that renders again
	// brings new tokens for the same video; those must not reload it.
	const key = `${resourceId}:${signed?.publicPlaybackId ?? muxPlaybackId}`
	const fromPage: LessonPlayback = { muxPlaybackId, tokens, signed }
	const [playing, setPlaying] = React.useState({
		key,
		playback: fromPage,
		swapped: false,
	})
	const active = playing.key === key ? playing.playback : fromPage
	if (playing.key !== key)
		setPlaying({ key, playback: fromPage, swapped: false })

	const keeperRef = React.useRef<SignedPassKeeper | null>(null)
	const startKeeper = React.useEffectEvent(() => {
		const player = playerRef.current
		if (!active.signed || !signed || !moduleSlug || !player) return
		const { resourceId: videoId, lessonSlug, isSolution } = signed

		const keeper = createSignedPassKeeper({
			initial: active,
			renew: (reason) =>
				client.lessonPlayback.renew.mutate({
					moduleSlug,
					lessonSlug,
					isSolution,
					reason,
				}),
			needsVideo: () =>
				(!player.paused && !player.ended) ||
				// `<mux-player>` has no `seeking` of its own.
				Boolean(player.media?.seeking),
			apply: (playback) => {
				onSwap()
				setPlaying({ key, playback, swapped: true })
			},
			// The page runs the same check and knows what to show instead.
			refused: () => {
				player.pause()
				router.refresh()
			},
			gaveUp: (reason) =>
				reportSignedPlayback({
					event: 'fallback',
					resourceId: videoId,
					reason,
				}),
			online: () => navigator.onLine !== false,
		})
		keeperRef.current = keeper

		const check = () => keeper.check()
		const onPlay = () => {
			if (keeper.isRefused()) {
				player.pause()
				router.refresh()
			} else keeper.check()
		}
		const onError = (event: Event) => {
			// Mux's error object, which the player's types leave out.
			const { error } = player.media as unknown as {
				error?: PlayerError | null
			}
			const status = error?.data?.response?.code ?? error?.data?.status ?? 0
			const refusal =
				(status >= 400 && status < 500) ||
				isTokenError(error?.muxCode) ||
				keeper.expired()
			const recovering = refusal && keeper.passRefused()
			reportSignedPlayback({
				event: 'player_error',
				resourceId: videoId,
				code: error?.code ?? 0,
				muxCode: error?.muxCode ?? 0,
				status,
			})
			// Capture phase, so this runs before Mux Player opens its error dialog
			// over a video that is about to carry on.
			if (recovering) event.stopImmediatePropagation()
		}
		player.addEventListener('play', onPlay)
		player.addEventListener('seeking', check)
		player.addEventListener('error', onError, { capture: true })
		document.addEventListener('visibilitychange', check)
		window.addEventListener('pageshow', check)
		window.addEventListener('online', check)
		return () => {
			keeper.dispose()
			keeperRef.current = null
			player.removeEventListener('play', onPlay)
			player.removeEventListener('seeking', check)
			player.removeEventListener('error', onError, { capture: true })
			document.removeEventListener('visibilitychange', check)
			window.removeEventListener('pageshow', check)
			window.removeEventListener('online', check)
		}
	})
	React.useEffect(() => startKeeper(), [key])

	// `<mux-player>` stores new `tokens` but reads them only when an attribute is
	// set. With the same playback id nothing sets one, so set it again. Runs
	// after Mux's own effect has stored the tokens.
	React.useEffect(() => {
		if (playing.swapped && playing.playback.tokens)
			playerRef.current?.setAttribute(
				'playback-id',
				playing.playback.muxPlaybackId,
			)
	}, [playerRef, playing])

	const offer = React.useEffectEvent(() => keeperRef.current?.offer(fromPage))
	const pass = tokens?.playback
	React.useEffect(() => offer(), [key, muxPlaybackId, pass])

	return active
}
