// @vitest-environment happy-dom
import { act } from 'react'
import type { LessonPlayback } from '@/lib/signed-playback'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AuthedVideoPlayer } from './authed-video-player'

const mocks = vi.hoisted(() => ({
	mux: vi.fn(),
	player: null as unknown as FakePlayer,
	play: vi.fn(),
	renew: vi.fn(),
	save: vi.fn(() => Promise.resolve(null)),
	report: vi.fn(),
	refresh: vi.fn(),
	setPrefs: vi.fn(),
	prefs: {
		autoplay: false,
		playbackRate: 1,
		volume: 1,
		allowLowResolution: false,
	},
	chip: vi.fn(),
}))

/** The parts of `<mux-player>` this code touches. */
class FakePlayer extends EventTarget {
	currentTime = 0
	duration = 300
	paused = true
	ended = false
	playbackRate = 1
	readyState = 4
	media: {
		error: unknown
		seeking: boolean
		nativeEl?: { error: unknown }
	} = { error: null, seeking: false }
	async play() {
		mocks.play()
		this.paused = false
	}
	pause = vi.fn(() => {
		this.paused = true
	})
	setAttribute = vi.fn()
	removeAttribute = vi.fn()
	addEventListener = vi.fn(super.addEventListener)
}

vi.mock('@mux/mux-player-react', async () => {
	const React = await import('react')
	return {
		default: React.forwardRef(function MuxPlayer(props: object, ref) {
			React.useImperativeHandle(ref, () => mocks.player as never)
			mocks.mux(props)
			return null
		}),
	}
})
vi.mock('next/navigation', () => {
	const router = { push: vi.fn(), prefetch: vi.fn(), refresh: mocks.refresh }
	return {
		useRouter: () => router,
		useSearchParams: () => new URLSearchParams(),
	}
})
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: null }) }))
vi.mock('@/trpc/react', () => {
	const utils = {
		client: {
			progress: {
				setPlaybackPosition: { mutate: mocks.save },
				setCompleted: { mutate: vi.fn() },
			},
			lessonPlayback: { renew: { mutate: mocks.renew } },
		},
	}
	return { api: { useUtils: () => utils } }
})
vi.mock('@/lib/signed-playback-events', () => ({
	reportSignedPlayback: mocks.report,
}))
vi.mock('@coursebuilder/ui/hooks/use-video-player-overlay', () => ({
	useVideoPlayerOverlay: () => ({ dispatch: vi.fn() }),
}))
vi.mock('@/components/player/player-gesture-shell', () => ({
	PlayerGestureShell: ({
		children,
		overlay,
	}: Record<'children' | 'overlay', React.ReactNode>) => (
		<>
			{children}
			{overlay}
		</>
	),
}))
vi.mock('@/components/player/resume-chip', () => ({
	ResumeChip: ({ resumedAt }: { resumedAt: number | null }) => {
		mocks.chip(resumedAt)
		return null
	},
}))
vi.mock('@/components/video-chapters/use-mux-chapters', () => ({
	useMuxChapters: () => {},
}))
vi.mock('@/hooks/use-mux-metadata', () => ({ useMuxMetadata: () => ({}) }))
vi.mock('@/hooks/use-mux-player', () => ({
	useMuxPlayer: () => ({
		playerPrefs: mocks.prefs,
		setPlayerPrefs: mocks.setPrefs,
		setMuxPlayerRef: vi.fn(),
	}),
}))
vi.mock('@/hooks/use-video-quality-pref', () => ({
	useVideoQualityPref: () => () => {},
}))
vi.mock('@/hooks/use-mux-player-prefs', () => ({
	clearStaleCaptions: () => {},
	redrawCaptions: () => {},
	handleTextTrackChange: () => {},
	setPreferredTextTrack: () => {},
	setPreferredPlaybackRate: (
		ref: { current: FakePlayer },
		playbackRate: number,
	) => {
		ref.current.playbackRate = playbackRate
	},
}))
vi.mock('@/utils/analytics', () => ({ track: vi.fn() }))
vi.mock('@/utils/get-adjacent-workshop-resources', () => ({
	getAdjacentWorkshopResources: () => ({}),
}))
vi.mock('../workshops/_components/workshop-navigation-provider', () => ({
	useWorkshopNavigation: () => null,
}))
vi.mock('./module-progress-provider', () => ({
	useModuleProgress: () => ({ moduleProgress: null }),
}))
vi.mock('./autoplay-toggle', () => ({ AutoPlayToggle: () => null }))
vi.mock('./use-set-lesson-completed', () => ({
	useSetLessonCompleted: () => vi.fn(),
}))

const TTL = 21600
const signedPlayback = (pass: string): LessonPlayback => ({
	muxPlaybackId: 'signed-1',
	tokens: {
		playback: pass,
		playbackAllowing480p: `${pass}-480p`,
		thumbnail: 't',
		storyboard: 's',
	},
	signed: {
		assetId: 'asset-1',
		publicPlaybackId: 'public-1',
		expiresAt: Math.floor(Date.now() / 1000) + TTL,
		ttlSeconds: TTL,
	},
})
/** A request that never got an answer. */
const LOST = { code: 2, muxCode: 0, data: { response: { code: 0 } } }
const EXPIRED = { code: 2, muxCode: 2403210, data: { response: { code: 403 } } }

let root: ReturnType<typeof createRoot>
const sessionPositions = new Map<string, number>()

async function render(
	playback: LessonPlayback,
	{
		id = 'lesson-1',
		lessonSlug = 'lesson-slug',
		isSolution = false,
		publicPlaybackId = 'public-1',
	} = {},
) {
	await act(async () => {
		root.render(
			<AuthedVideoPlayer
				resource={{ id, type: 'lesson', fields: {}, resources: [] } as never}
				muxPlaybackId={playback.muxPlaybackId}
				tokens={playback.tokens}
				signed={
					playback.signed && {
						...playback.signed,
						publicPlaybackId,
						lessonSlug,
						isSolution,
					}
				}
				savedPosition={12}
				sessionPositions={sessionPositions}
				moduleSlug="workshop-slug"
				moduleType="workshop"
			/>,
		)
	})
}
const props = () =>
	mocks.mux.mock.lastCall![0] as Record<string, (event?: object) => void> & {
		playbackId: string
		tokens?: { playback: string }
	}
const fire = (name: string) =>
	act(async () => props()[name]!({ target: mocks.player }))
/** Load the source, then play to 100 seconds. */
async function watch({ paused = false } = {}) {
	await fire('onLoadedMetadata')
	await fire('onLoadedData')
	mocks.player.paused = paused
	mocks.player.currentTime = 100
	mocks.play.mockClear()
}
/** Mux Player's own dialog listens after ours. Did it hear the error? */
async function muxError(error: object | null) {
	const dialog = vi.fn()
	mocks.player.addEventListener('error', dialog)
	// Every failure has an error object of its own.
	mocks.player.media.error = error && { ...error }
	await act(async () => {
		mocks.player.dispatchEvent(new Event('error'))
		await vi.advanceTimersByTimeAsync(1000)
	})
	return dialog.mock.calls.length > 0
}
/** The browser empties the element, then loads the new source. */
async function reload(meanwhile?: () => Promise<void> | void) {
	mocks.player.media.error = null
	mocks.player.currentTime = 0
	mocks.player.paused = true
	mocks.player.playbackRate = 1
	await fire('onEmptied')
	await fire('onRateChange')
	await fire('onTimeUpdate')
	await fire('onLoadStart')
	await fire('onRateChange')
	await meanwhile?.()
	await fire('onLoadedMetadata')
	await fire('onLoadedData')
}

describe('a signed lesson video', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) })
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		mocks.player = new FakePlayer()
		mocks.prefs = {
			autoplay: false,
			playbackRate: 1,
			volume: 1,
			allowLowResolution: false,
		}
		mocks.renew.mockImplementation(async () => ({
			status: 'ok',
			playback: signedPlayback('pass-2'),
		}))
		sessionPositions.clear()
		root = createRoot(document.createElement('div'))
	})
	afterEach(() => {
		act(() => root.unmount())
		vi.useRealTimers()
	})

	it('carries on from the same second when Mux refuses an old pass', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		mocks.player.playbackRate = 1.5
		vi.setSystemTime(Date.now() + 7 * 3_600_000)

		expect(await muxError(EXPIRED)).toBe(false)
		expect(props().playbackId).toBe('signed-1')
		expect(props().tokens?.playback).toBe('pass-2')
		// Same playback id, so Mux Player has to be told to look at the tokens.
		expect(mocks.player.setAttribute).toHaveBeenCalledWith(
			'playback-id',
			'signed-1',
		)

		mocks.setPrefs.mockClear()
		mocks.save.mockClear()
		await reload()
		expect(mocks.player.currentTime).toBe(100)
		expect(mocks.play).toHaveBeenCalledTimes(1)
		expect(mocks.player.playbackRate).toBe(1.5)
		// The reload's own speed reset, zero position and start say nothing about
		// the viewer.
		expect(mocks.setPrefs).not.toHaveBeenCalled()
		expect(mocks.save).not.toHaveBeenCalled()
		expect(mocks.report.mock.calls).toEqual([
			[
				{
					event: 'player_error',
					assetId: 'asset-1',
					code: 2,
					muxCode: 2403210,
					status: 403,
				},
			],
		])
	})

	it('keeps what the viewer picks while the video reloads', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		mocks.player.playbackRate = 1.25
		await muxError(EXPIRED)
		mocks.setPrefs.mockClear()
		await reload(async () => {
			// The controls already have the old place and speed to start from.
			expect(mocks.player.currentTime).toBe(100)
			expect(mocks.player.playbackRate).toBe(1.25)
			mocks.player.currentTime += 5
			mocks.player.playbackRate = 1.5
			await fire('onRateChange')
		})
		expect(mocks.player.currentTime).toBe(105)
		expect(mocks.player.playbackRate).toBe(1.5)
		expect(mocks.setPrefs.mock.calls).toEqual([[{ playbackRate: 1.5 }]])
	})

	it('keeps it through a reload that fails', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(LOST)
		await fire('onEmptied')
		mocks.player.currentTime = 0
		mocks.player.paused = true
		await fire('onLoadStart')
		mocks.player.currentTime = 200
		mocks.player.playbackRate = 1.5
		await fire('onRateChange')
		await muxError(LOST)
		expect(props().playbackId).toBe('public-1')
		await reload()
		expect(mocks.player.currentTime).toBe(200)
		expect(mocks.player.playbackRate).toBe(1.5)
		expect(mocks.play).toHaveBeenCalledTimes(1)
	})

	it('names the lesson when it renews, never a playback id', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(EXPIRED)
		expect(mocks.renew.mock.calls).toEqual([
			[
				{
					moduleSlug: 'workshop-slug',
					lessonSlug: 'lesson-slug',
					isSolution: false,
					reason: 'player_error',
				},
			],
		])
	})

	it('stays paused if it was paused, even with autoplay on', async () => {
		mocks.prefs = { ...mocks.prefs, autoplay: true }
		await render(signedPlayback('pass-1'))
		await watch({ paused: true })
		await muxError(EXPIRED)
		await reload()
		expect(mocks.player.currentTime).toBe(100)
		expect(mocks.play).not.toHaveBeenCalled()
	})

	it('starts as usual when the first pass never loaded anything', async () => {
		await render(signedPlayback('pass-1'))
		await muxError(EXPIRED)
		await reload()
		expect(mocks.player.currentTime).toBe(12) // the saved position
	})

	it('gives the picture new life on play after a sleep', async () => {
		await render(signedPlayback('pass-1'))
		await watch({ paused: true })
		vi.setSystemTime(Date.now() + 9 * 3_600_000)
		await act(async () => {
			document.dispatchEvent(new Event('visibilitychange'))
			await vi.advanceTimersByTimeAsync(0)
		})
		// Renewed on waking, and held: a paused video is not reloaded.
		expect(mocks.renew.mock.calls).toEqual([
			[expect.objectContaining({ reason: 'after_sleep' })],
		])
		expect(props().tokens?.playback).toBe('pass-1')
		mocks.player.paused = false
		await act(async () => void mocks.player.dispatchEvent(new Event('play')))
		expect(props().tokens?.playback).toBe('pass-2')
	})

	it('gives a paused video its new pass when the viewer moves it', async () => {
		await render(signedPlayback('pass-1'))
		await watch({ paused: true })
		vi.setSystemTime(Date.now() + 9 * 3_600_000)
		await act(async () => {
			document.dispatchEvent(new Event('visibilitychange'))
			await vi.advanceTimersByTimeAsync(0)
		})
		mocks.player.currentTime = 200
		mocks.player.media.seeking = true
		await act(async () => void mocks.player.dispatchEvent(new Event('seeking')))
		expect(props().tokens?.playback).toBe('pass-2')
		mocks.player.media.seeking = false
		await reload()
		expect(mocks.player.currentTime).toBe(200)
		expect(mocks.play).not.toHaveBeenCalled()
	})

	it('falls to the public id, and says so, when renewal fails twice', async () => {
		mocks.renew.mockRejectedValue(new Error('offline'))
		await render(signedPlayback('pass-1'))
		await watch()
		vi.setSystemTime(Date.now() + 7 * 3_600_000)
		expect(await muxError(EXPIRED)).toBe(false)
		await act(async () => void (await vi.advanceTimersByTimeAsync(1000)))
		expect(props().playbackId).toBe('public-1')
		expect(props().tokens).toBeUndefined()
		expect(mocks.report).toHaveBeenLastCalledWith({
			event: 'fallback',
			assetId: 'asset-1',
			reason: 'renewal_failed',
		})
		await reload()
		expect(mocks.player.currentTime).toBe(100)
	})

	it('lets the page answer when the viewer may no longer watch', async () => {
		mocks.renew.mockResolvedValue({ status: 'refused' })
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(EXPIRED)
		await act(async () => void (await vi.advanceTimersByTimeAsync(2000)))
		expect(mocks.renew).toHaveBeenCalledTimes(2)
		expect(mocks.player.pause).toHaveBeenCalled()
		expect(mocks.refresh).toHaveBeenCalledTimes(1)
		expect(props().playbackId).toBe('signed-1')
		expect(props().tokens?.playback).toBe('pass-1')
	})

	it('never gives the public id to a viewer who lost access', async () => {
		mocks.renew.mockResolvedValue({ status: 'refused' })
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(LOST)
		await muxError(LOST)
		await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
		expect(props().playbackId).toBe('signed-1')
		expect(mocks.player.pause).toHaveBeenCalled()
		expect(mocks.refresh).toHaveBeenCalledTimes(1)
		// Pressing play asks the page again.
		mocks.player.pause.mockClear()
		await act(async () => void mocks.player.dispatchEvent(new Event('play')))
		expect(mocks.player.pause).toHaveBeenCalledTimes(1)
		expect(mocks.refresh).toHaveBeenCalledTimes(2)
	})

	it('goes back to a pass when the public id fails', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(LOST)
		await muxError(LOST)
		expect(props().playbackId).toBe('public-1')
		await reload()
		await muxError(LOST)
		await act(async () => void (await vi.advanceTimersByTimeAsync(2000)))
		expect(props().playbackId).toBe('signed-1')
		expect(props().tokens?.playback).toBe('pass-2')
		await reload()
		expect(mocks.player.currentTime).toBe(100)
	})

	it('reports a video that stays down once, until it plays again', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		for (let i = 0; i < 12; i++) {
			await muxError(LOST)
			await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
		}
		const events = () =>
			mocks.report.mock.calls.map(([e]) => e.reason ?? e.code)
		expect(events()).toEqual([2, 'reload_failed'])
		await act(async () => void mocks.player.dispatchEvent(new Event('playing')))
		await muxError(LOST)
		expect(events()).toEqual([2, 'reload_failed', 2])
	})

	it('hears an error before Mux Player opens its dialog', async () => {
		await render(signedPlayback('pass-1'))
		expect(mocks.player.addEventListener).toHaveBeenCalledWith(
			'error',
			expect.any(Function),
			{ capture: true },
		)
	})

	it('loads the same pass again after an error that is not about the pass', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		expect(await muxError(LOST)).toBe(false)
		expect(mocks.renew).not.toHaveBeenCalled()
		expect(mocks.report).toHaveBeenCalledWith(
			expect.objectContaining({ event: 'player_error', status: 0 }),
		)
		// Nothing Mux Player can see has changed, so the id goes away and returns.
		expect(mocks.player.removeAttribute.mock.calls).toEqual([['playback-id']])
		expect(mocks.player.setAttribute.mock.calls).toEqual([
			['playback-id', 'signed-1'],
		])
		await reload()
		expect(mocks.player.currentTime).toBe(100)
		expect(mocks.play).toHaveBeenCalledTimes(1)
	})

	it('keeps the place through a pass change that fails twice', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		vi.setSystemTime(Date.now() + 7 * 3_600_000)
		await muxError(EXPIRED)
		expect(props().tokens?.playback).toBe('pass-2')
		mocks.player.currentTime = 0
		mocks.player.paused = true
		expect(await muxError(LOST)).toBe(false)
		expect(await muxError(LOST)).toBe(false)
		expect(props().playbackId).toBe('public-1')
		expect(mocks.report).toHaveBeenCalledWith({
			event: 'fallback',
			assetId: 'asset-1',
			reason: 'reload_failed',
		})
		await reload()
		expect(mocks.player.currentTime).toBe(100)
		expect(mocks.play).toHaveBeenCalledTimes(1)
	})

	it('keeps the place when a reload breaks half way', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(LOST)
		mocks.player.media.error = null
		await fire('onLoadedMetadata')
		mocks.player.currentTime = 0
		await muxError(LOST)
		expect(props().playbackId).toBe('public-1')
		await reload()
		expect(mocks.player.currentTime).toBe(100)
	})

	it('plays on after the built-in player pauses itself on an error', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		mocks.player.media.nativeEl = { error: { code: 4 } }
		mocks.player.paused = true
		await fire('onPause')
		await muxError(EXPIRED)
		mocks.player.media.nativeEl = { error: null }
		await reload()
		expect(mocks.play).toHaveBeenCalledTimes(1)
	})

	it('tries again when the browser reports an error and nobody explains it', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		mocks.player.readyState = 0
		await muxError(null)
		expect(mocks.report).not.toHaveBeenCalled()
		await act(async () => void (await vi.advanceTimersByTimeAsync(4000)))
		expect(mocks.player.removeAttribute).toHaveBeenCalledTimes(1)
	})

	it('rescues a video that ran dry while offline', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		mocks.player.readyState = 1
		await act(async () => {
			window.dispatchEvent(new Event('offline'))
			window.dispatchEvent(new Event('online'))
			await vi.advanceTimersByTimeAsync(4000)
		})
		expect(mocks.player.removeAttribute).not.toHaveBeenCalled()
		await act(async () => void (await vi.advanceTimersByTimeAsync(2000)))
		expect(mocks.player.removeAttribute).toHaveBeenCalledTimes(1)
	})

	it('tries at once when the connection comes back', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		mocks.player.media.error = LOST
		await act(async () => {
			mocks.player.dispatchEvent(new Event('error'))
			window.dispatchEvent(new Event('online'))
		})
		expect(mocks.player.removeAttribute).toHaveBeenCalledTimes(1)
	})

	it('does not make the play button wait for the next try', async () => {
		await render(signedPlayback('pass-1'))
		await watch({ paused: true })
		mocks.player.media.error = LOST
		await act(async () => {
			mocks.player.dispatchEvent(new Event('error'))
			mocks.player.dispatchEvent(new Event('mediaplayrequest'))
		})
		expect(mocks.player.removeAttribute).toHaveBeenCalledTimes(1)
	})

	it("plays the pass that fits the viewer's quality choice", async () => {
		mocks.prefs = { ...mocks.prefs, allowLowResolution: true }
		await render(signedPlayback('pass-1'))
		expect(props().tokens).toEqual({
			playback: 'pass-1-480p',
			thumbnail: 't',
			storyboard: 's',
		})
		mocks.prefs = { ...mocks.prefs, allowLowResolution: false }
		await render(signedPlayback('pass-1'))
		expect(props().tokens?.playback).toBe('pass-1')
	})

	it('changes quality under a playing video without losing the place', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		mocks.prefs = { ...mocks.prefs, allowLowResolution: true }
		await render(signedPlayback('pass-1'))
		expect(props().tokens?.playback).toBe('pass-1-480p')
		expect(mocks.player.setAttribute.mock.calls).toEqual([
			['playback-id', 'signed-1'],
		])
		await reload()
		expect(mocks.player.currentTime).toBe(100)
		// And a new pass keeps the choice.
		vi.setSystemTime(Date.now() + 7 * 3_600_000)
		await muxError(EXPIRED)
		expect(props().tokens?.playback).toBe('pass-2-480p')
	})

	it('renews the next lesson too, by its own name', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await render(signedPlayback('next-1'), {
			id: 'solution-2',
			lessonSlug: 'lesson-two',
			isSolution: true,
			publicPlaybackId: 'public-2',
		})
		expect(props().tokens?.playback).toBe('next-1')
		mocks.renew.mockResolvedValue({
			status: 'ok',
			playback: signedPlayback('next-2'),
		})
		await muxError(EXPIRED)
		expect(mocks.renew.mock.calls).toEqual([
			[
				{
					moduleSlug: 'workshop-slug',
					lessonSlug: 'lesson-two',
					isSolution: true,
					reason: 'player_error',
				},
			],
		])
		expect(props().tokens?.playback).toBe('next-2')
	})

	it('loads again when a reload hangs, but not one that has shown a picture', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(LOST)
		expect(mocks.player.removeAttribute).toHaveBeenCalledTimes(1)
		mocks.player.readyState = 1
		await act(async () => void (await vi.advanceTimersByTimeAsync(31_000)))
		await act(async () => void (await vi.advanceTimersByTimeAsync(2000)))
		expect(props().playbackId).toBe('public-1')
		await act(
			async () => void mocks.player.dispatchEvent(new Event('loadeddata')),
		)
		mocks.renew.mockClear()
		await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)))
		expect(mocks.renew).not.toHaveBeenCalled()
	})

	it('shows the error once the quiet tries are over', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		const shown = []
		for (let i = 0; i < 4; i++) {
			shown.push(await muxError(LOST))
			await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
		}
		expect(shown).toEqual([false, false, false, true])
	})

	it('counts a failure that is reported twice once', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(EXPIRED)
		await muxError(EXPIRED)
		expect(props().playbackId).toBe('public-1')
		// The same report again, with the public video already loading.
		const dialog = vi.fn()
		mocks.player.addEventListener('error', dialog)
		await act(async () => void mocks.player.dispatchEvent(new Event('error')))
		expect(dialog).not.toHaveBeenCalled()
		await reload()
		mocks.renew.mockClear()
		await act(async () => {
			mocks.player.dispatchEvent(new Event('loadeddata'))
			await vi.advanceTimersByTimeAsync(60_000)
		})
		expect(mocks.renew).not.toHaveBeenCalled()
		expect(props().playbackId).toBe('public-1')
	})

	it('does not blame a new video for an error nobody explained', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(LOST)
		await muxError(LOST)
		await muxError(LOST) // The public id too. The next try is a second away.
		mocks.player.media.error = null
		mocks.player.readyState = 1
		await act(async () => {
			mocks.player.dispatchEvent(new Event('error'))
			await vi.advanceTimersByTimeAsync(1000)
		})
		expect(props().tokens?.playback).toBe('pass-2')
		mocks.player.setAttribute.mockClear()
		await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)))
		expect(mocks.player.setAttribute).not.toHaveBeenCalled()
	})

	it.each(['the button', 'play()'])(
		'starts by itself after a first load that failed, once asked by %s',
		async (how) => {
			await render(signedPlayback('pass-1'))
			await act(async () => {
				mocks.player.media.error = { ...LOST }
				mocks.player.dispatchEvent(new Event('error'))
				if (how === 'play()') {
					await mocks.player.play()
					// The browser's own player ignores that when it is broken.
					mocks.player.paused = true
				} else mocks.player.dispatchEvent(new Event('mediaplayrequest'))
			})
			mocks.play.mockClear()
			await reload()
			expect(mocks.play).toHaveBeenCalledTimes(1)
			expect(mocks.player.currentTime).toBe(12) // the saved position
		},
	)

	it('gives the player back as it was', async () => {
		const { play } = mocks.player
		await render(signedPlayback('pass-1'))
		await act(async () => root.render(null))
		expect(mocks.player.play).toBe(play)
	})

	it('stays paused after a first load that failed, if nobody asked', async () => {
		await render(signedPlayback('pass-1'))
		await muxError(LOST)
		await muxError(LOST)
		await reload()
		expect(mocks.play).not.toHaveBeenCalled()
	})

	it('tries a dead video as soon as something calls play()', async () => {
		await render(signedPlayback('pass-1'))
		for (let i = 0; i < 4; i++) {
			await muxError(LOST)
			await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
		}
		mocks.player.setAttribute.mockClear()
		await act(async () => void (await vi.advanceTimersByTimeAsync(3_600_000)))
		expect(mocks.player.setAttribute).not.toHaveBeenCalled()
		await act(async () => void (await mocks.player.play()))
		expect(mocks.player.setAttribute).toHaveBeenCalledTimes(1)
	})

	it('lets a refused viewer back in when the page plays the same public id', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(LOST)
		await muxError(LOST)
		expect(props().playbackId).toBe('public-1')
		await reload()
		mocks.renew.mockResolvedValue({ status: 'refused' })
		await muxError(LOST)
		await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
		expect(mocks.refresh).toHaveBeenCalledTimes(1)
		// Asking a dead video to play asks the page again.
		await act(async () => void (await mocks.player.play()))
		expect(mocks.refresh).toHaveBeenCalledTimes(2)

		await render({ muxPlaybackId: 'public-1' })
		mocks.player.pause.mockClear()
		mocks.player.removeAttribute.mockClear()
		await act(async () => void mocks.player.dispatchEvent(new Event('play')))
		expect(mocks.player.pause).not.toHaveBeenCalled()
		expect(mocks.refresh).toHaveBeenCalledTimes(2)
		expect(props().playbackId).toBe('public-1')
	})

	it('starts the next lesson at its own place, not where the last one was', async () => {
		// The browser keeps a place it is given before anything has loaded, and
		// uses it for whatever loads next.
		await render(signedPlayback('pass-1'))
		await watch()
		await muxError(LOST)
		mocks.player.currentTime = 0
		await fire('onEmptied')
		await fire('onLoadStart')
		expect(mocks.player.currentTime).toBe(100)
		await render(
			{ ...signedPlayback('next-1'), muxPlaybackId: 'signed-2' },
			{
				id: 'lesson-2',
				lessonSlug: 'lesson-two',
				publicPlaybackId: 'public-2',
			},
		)
		expect(mocks.player.currentTime).toBe(0)
		expect(sessionPositions.get('lesson-1')).toBe(100)
	})

	it('does not touch the place of a video that was playing', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await render(
			{ ...signedPlayback('next-1'), muxPlaybackId: 'signed-2' },
			{
				id: 'lesson-2',
				lessonSlug: 'lesson-two',
				publicPlaybackId: 'public-2',
			},
		)
		expect(mocks.player.currentTime).toBe(100)
	})

	it('leaves nothing of the last lesson behind', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		// Change lesson in the middle of a reload, with a renewal on its way.
		await muxError(LOST)
		let answer = (_: object) => {}
		mocks.renew.mockReturnValueOnce(
			new Promise((resolve) => (answer = resolve)),
		)
		await muxError(LOST)
		expect(mocks.renew).toHaveBeenCalledTimes(1)
		await render(
			{
				...signedPlayback('next-1'),
				muxPlaybackId: 'signed-2',
			},
			{
				id: 'lesson-2',
				lessonSlug: 'lesson-two',
				publicPlaybackId: 'public-2',
			},
		)
		await act(async () => {
			answer({ status: 'ok', playback: signedPlayback('late') })
		})
		mocks.play.mockClear()
		await reload(() => expect(mocks.player.currentTime).toBe(0))
		expect(props().playbackId).toBe('signed-2')
		expect(mocks.player.currentTime).toBe(12) // its own saved position
		expect(mocks.play).not.toHaveBeenCalled()
		mocks.renew.mockClear()
		await act(
			async () => void (await vi.advanceTimersByTimeAsync(12 * 3_600_000)),
		)
		expect(mocks.renew).toHaveBeenCalled()
		for (const [asked] of mocks.renew.mock.calls)
			expect(asked.lessonSlug).toBe('lesson-two')
	})

	it("uses the page's own new pass before it asks for one", async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		vi.setSystemTime(Date.now() + 1000)
		await render(signedPlayback('from-page'))
		await muxError(EXPIRED)
		expect(props().tokens?.playback).toBe('from-page')
		expect(mocks.renew).not.toHaveBeenCalled()
	})

	it('does not reload when the page renders again with new tokens', async () => {
		await render(signedPlayback('pass-1'))
		await watch()
		await render(signedPlayback('from-page'))
		expect(props().tokens?.playback).toBe('pass-1')
		expect(mocks.player.setAttribute).not.toHaveBeenCalled()
	})

	it('does nothing at all for an unsigned video', async () => {
		await render({ muxPlaybackId: 'public-1' })
		await watch()
		expect(await muxError(EXPIRED)).toBe(true)
		await act(async () => void (await vi.advanceTimersByTimeAsync(86_400_000)))
		expect(props().playbackId).toBe('public-1')
		expect(props().tokens).toBeUndefined()
		// Only this test's own listener.
		expect(mocks.player.addEventListener).toHaveBeenCalledTimes(1)
		expect(mocks.player.setAttribute).not.toHaveBeenCalled()
		expect(mocks.renew).not.toHaveBeenCalled()
		expect(mocks.report).not.toHaveBeenCalled()
	})
})
