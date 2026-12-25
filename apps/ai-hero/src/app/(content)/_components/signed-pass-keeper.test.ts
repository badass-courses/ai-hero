import type { LessonPlayback } from '@/lib/signed-playback'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSignedPassKeeper } from './signed-pass-keeper'

const HOUR = 3_600_000
const MINUTE = 60_000
const TTL = 6 * 60 * 60
const PUBLIC = { muxPlaybackId: 'public-1' }

let minted = 0
/** A pass minted now, as the server does. */
const mint = (name = `pass-${++minted}`): LessonPlayback => ({
	muxPlaybackId: 'signed-1',
	tokens: {
		playback: name,
		playbackAllowing480p: `${name}-480p`,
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

function open(initial = mint()) {
	const player = { playing: true, online: true, picture: true }
	const renew = vi.fn(
		async (
			_reason: string,
		): Promise<
			{ status: 'ok'; playback: LessonPlayback } | { status: 'refused' }
		> => ({ status: 'ok', playback: mint() }),
	)
	const apply = vi.fn((_playback: LessonPlayback, _again: boolean) => {})
	const refused = vi.fn()
	const gaveUp = vi.fn()
	const keeper = createSignedPassKeeper({
		initial,
		renew,
		needsVideo: () => player.playing,
		hasPicture: () => player.picture,
		apply,
		refused,
		gaveUp,
		online: () => player.online,
	})
	const applied = () =>
		apply.mock.calls.map(([p]) => p.tokens?.playback ?? p.muxPlaybackId)
	return { player, renew, apply, applied, refused, gaveUp, keeper }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** The machine sleeps: the clock moves, no timer runs. */
const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms)

describe('keeping a signed video playable', () => {
	beforeEach(() => {
		minted = 0
		vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) })
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it('renews before expiry and changes a playing video only at the end', async () => {
		const s = open()
		await pass(6 * HOUR - 11 * MINUTE)
		expect(s.renew).not.toHaveBeenCalled()
		await pass(2 * MINUTE)
		expect(s.renew.mock.calls).toEqual([['before_expiry']])
		expect(s.apply).not.toHaveBeenCalled()
		await pass(8 * MINUTE)
		expect(s.apply).not.toHaveBeenCalled()
		await pass(MINUTE - 10_000)
		expect(s.applied()).toEqual(['pass-2'])
	})

	it('keeps going for days', async () => {
		const s = open()
		await pass(48 * HOUR)
		expect(s.apply.mock.calls.length).toBeGreaterThanOrEqual(8)
		expect(s.gaveUp).not.toHaveBeenCalled()
	})

	it('leaves a paused video alone until it is played', async () => {
		const s = open()
		s.player.playing = false
		await pass(20 * HOUR)
		expect(s.renew.mock.calls.length).toBeGreaterThan(1)
		expect(s.apply).not.toHaveBeenCalled()
		s.player.playing = true
		s.keeper.check()
		expect(s.apply).toHaveBeenCalledTimes(1)
	})

	it('renews after a sleep past expiry', async () => {
		const s = open()
		sleep(9 * HOUR)
		s.keeper.check()
		await pass(0)
		expect(s.renew.mock.calls).toEqual([['after_sleep']])
		expect(s.applied()).toEqual(['pass-2'])
	})

	it('waits for a connection, and does not count being offline', async () => {
		const s = open()
		s.player.online = false
		sleep(9 * HOUR)
		s.keeper.check()
		await pass(HOUR)
		expect(s.renew).not.toHaveBeenCalled()
		s.player.online = true
		s.keeper.check()
		await pass(0)
		expect(s.applied()).toEqual(['pass-2'])
		expect(s.gaveUp).not.toHaveBeenCalled()
	})

	it('renews at once when Mux refuses a pass that has run out', async () => {
		const s = open()
		s.player.playing = false
		sleep(7 * HOUR)
		expect(s.keeper.failed({ refusal: true })).toBe(true)
		await pass(0)
		expect(s.applied()).toEqual(['pass-2'])
	})

	it('renews when Mux refuses a pass that should still work', async () => {
		const s = open()
		await pass(HOUR)
		expect(s.keeper.failed({ refusal: true })).toBe(true)
		await pass(1000)
		expect(s.renew.mock.calls).toEqual([['player_error']])
		expect(s.applied()).toEqual(['pass-2'])
		expect(s.gaveUp).not.toHaveBeenCalled()
	})

	it('uses the public id when a stopped video fails to renew twice', async () => {
		const s = open()
		s.renew.mockRejectedValue(new Error('offline'))
		sleep(7 * HOUR)
		s.keeper.failed({ refusal: true })
		await pass(1500)
		expect(s.renew).toHaveBeenCalledTimes(2)
		expect(s.apply.mock.calls).toEqual([[PUBLIC, false]])
		expect(s.gaveUp.mock.calls).toEqual([['renewal_failed']])
		await pass(24 * HOUR)
		expect(s.renew).toHaveBeenCalledTimes(2)
	})

	it('does not wait on a renewal that never answers', async () => {
		const s = open()
		s.renew.mockReturnValue(new Promise(() => {}))
		sleep(7 * HOUR)
		s.keeper.failed({ refusal: true })
		await pass(25_000)
		expect(s.apply.mock.calls).toEqual([[PUBLIC, false]])
	})

	it('lets a good video play on after two early failures, then uses the public id', async () => {
		const s = open()
		s.renew.mockRejectedValue(new Error('offline'))
		await pass(6 * HOUR - 5 * MINUTE)
		expect(s.gaveUp).toHaveBeenCalledTimes(1)
		expect(s.apply).not.toHaveBeenCalled()
		await pass(5 * MINUTE)
		expect(s.apply.mock.calls).toEqual([[PUBLIC, false]])
		expect(s.gaveUp).toHaveBeenCalledTimes(1)
	})

	it('uses the public id when the key is wrong, so every pass is refused', async () => {
		const s = open()
		s.keeper.failed({ refusal: true })
		await pass(1000)
		expect(s.applied()).toEqual(['pass-2'])
		s.keeper.failed({ refusal: true })
		expect(s.applied()).toEqual(['pass-2', 'public-1'])
		expect(s.gaveUp.mock.calls).toEqual([['pass_refused']])
	})

	it('treats the same pass handed back as refused, since nothing would reload', async () => {
		const s = open(mint('same'))
		s.renew.mockImplementation(async () => ({
			status: 'ok',
			playback: mint('same'),
		}))
		s.keeper.failed({ refusal: true })
		await pass(5000)
		expect(s.apply.mock.calls).toEqual([[PUBLIC, false]])
	})

	it('hands over to the page when the server says no, and never to the public id', async () => {
		const s = open()
		s.renew.mockResolvedValue({ status: 'refused' })
		sleep(7 * HOUR)
		s.keeper.failed({ refusal: true })
		await pass(0)
		// Asked once more before anyone is stopped.
		expect(s.refused).not.toHaveBeenCalled()
		await pass(HOUR)
		expect(s.refused).toHaveBeenCalledTimes(1)
		expect(s.renew).toHaveBeenCalledTimes(2)
		expect(s.apply).not.toHaveBeenCalled()
		expect(s.gaveUp).not.toHaveBeenCalled()
	})

	it("holds a page render's new pass instead of reloading a playing video", async () => {
		const s = open()
		await pass(HOUR)
		s.keeper.offer(mint('from-page'))
		await pass(MINUTE)
		expect(s.apply).not.toHaveBeenCalled()
		await pass(5 * HOUR - 90_000)
		await pass(80_000)
		expect(s.applied()).toEqual(['from-page'])
	})

	it('believes the server when a page pass is older than it looks', async () => {
		// The router replays a page it loaded five and a half hours ago.
		const replayed = mint()
		sleep(5.5 * HOUR)
		const s = open(replayed)
		await pass(30 * MINUTE)
		expect(s.applied()).toEqual(['pass-2'])
	})

	it('does not loop when the clock on the machine is wrong', async () => {
		const skewed = mint()
		skewed.signed!.expiresAt -= 12 * 3600
		const s = open(skewed)
		await pass(HOUR)
		expect(s.renew).toHaveBeenCalledTimes(1)
	})

	describe('when a reload fails', () => {
		const LOST = { refusal: false }
		/** A video whose pass has just been changed, and is loading. */
		async function reloading() {
			const s = open()
			await pass(6 * HOUR - 15_000)
			expect(s.applied()).toEqual(['pass-2'])
			s.apply.mockClear()
			return s
		}

		it('loads the same pass again', async () => {
			const s = await reloading()
			expect(s.keeper.failed(LOST)).toBe(true)
			expect(s.apply).not.toHaveBeenCalled()
			await pass(1000)
			expect(s.apply.mock.calls).toEqual([
				[expect.objectContaining({ muxPlaybackId: 'signed-1' }), true],
			])
			expect(s.applied()).toEqual(['pass-2'])
			await pass(HOUR)
			expect(s.apply).toHaveBeenCalledTimes(1)
			expect(s.gaveUp).not.toHaveBeenCalled()
		})

		it('uses the public id if that fails too', async () => {
			const s = await reloading()
			s.keeper.failed(LOST)
			await pass(1000)
			expect(s.keeper.failed(LOST)).toBe(true)
			expect(s.apply.mock.lastCall).toEqual([PUBLIC, false])
			expect(s.gaveUp.mock.calls).toEqual([['reload_failed']])
		})

		it('never stops trying the public id', async () => {
			const s = await reloading()
			s.keeper.failed(LOST)
			await pass(1000)
			s.keeper.failed(LOST)
			s.apply.mockClear()
			const shown: boolean[] = []
			for (const wait of [1000, 2000, 5000, 10_000, 30_000, 30_000]) {
				shown.push(!s.keeper.failed(LOST))
				await pass(wait - 1)
				expect(s.apply).not.toHaveBeenCalled()
				await pass(1)
				expect(s.apply.mock.calls).toEqual([[PUBLIC, true]])
				s.apply.mockClear()
			}
			// The first tries are quick, so nobody has to see an error for them.
			expect(shown).toEqual([false, false, true, true, true, true])
		})

		it('counts two reports of one failure once', async () => {
			const s = await reloading()
			s.keeper.failed(LOST)
			s.keeper.failed(LOST)
			await pass(1000)
			expect(s.applied()).toEqual(['pass-2'])
		})

		it('does not make a viewer who presses play wait', async () => {
			const s = await reloading()
			s.keeper.failed(LOST)
			s.keeper.hurry()
			expect(s.applied()).toEqual(['pass-2'])
		})

		it('waits for a connection, but not for ever', async () => {
			const s = await reloading()
			s.player.online = false
			s.keeper.failed(LOST)
			await pass(29_000)
			expect(s.apply).not.toHaveBeenCalled()
			// Some machines say offline when they are not.
			await pass(2000)
			expect(s.applied()).toEqual(['pass-2'])
		})

		it('loads as soon as the connection is back', async () => {
			const s = await reloading()
			s.player.online = false
			s.keeper.failed(LOST)
			await pass(500)
			s.player.online = true
			s.keeper.hurry()
			expect(s.applied()).toEqual(['pass-2'])
		})

		it('takes a load that shows nothing for a failure, if the video is wanted', async () => {
			const s = await reloading()
			s.player.picture = false
			s.player.playing = false
			await pass(HOUR)
			expect(s.apply).not.toHaveBeenCalled()
			s.player.playing = true
			s.keeper.failed(LOST)
			await pass(1000)
			expect(s.apply).toHaveBeenCalledTimes(1)
			await pass(30_000)
			expect(s.apply.mock.lastCall).toEqual([PUBLIC, false])
		})

		it('keeps a loaded video that is offline at the end of its pass', async () => {
			const s = open()
			await pass(6 * HOUR - MINUTE)
			s.player.online = false
			await pass(2 * MINUTE)
			expect(s.apply).not.toHaveBeenCalled()
			s.player.online = true
			s.keeper.check()
			expect(s.applied()).toEqual(['pass-2'])
		})
	})

	describe('when the server says no', () => {
		it('lets a working pass play on, and asks again', async () => {
			const s = open()
			s.renew.mockResolvedValueOnce({ status: 'refused' })
			await pass(6 * HOUR - 9 * MINUTE - 1000)
			expect(s.renew).toHaveBeenCalledTimes(1)
			await pass(2000)
			expect(s.renew).toHaveBeenCalledTimes(2)
			await pass(9 * MINUTE)
			expect(s.applied()).toEqual(['pass-2'])
			expect(s.refused).not.toHaveBeenCalled()
		})

		it('hands over only once the pass has run out', async () => {
			const s = open()
			s.renew.mockResolvedValue({ status: 'refused' })
			await pass(6 * HOUR - 1000)
			expect(s.renew.mock.calls.length).toBeGreaterThan(5)
			expect(s.refused).not.toHaveBeenCalled()
			await pass(1000)
			expect(s.refused).toHaveBeenCalledTimes(1)
			expect(s.keeper.isRefused()).toBe(true)
			expect(s.apply).not.toHaveBeenCalled()
		})

		it('forgets a "no" once the server says yes', async () => {
			const s = open()
			s.renew.mockResolvedValueOnce({ status: 'refused' })
			await pass(6 * HOUR)
			s.renew.mockResolvedValueOnce({ status: 'refused' })
			sleep(7 * HOUR)
			s.keeper.failed({ refusal: true })
			await pass(0)
			expect(s.refused).not.toHaveBeenCalled()
		})
	})

	it('stops when disposed', async () => {
		const s = open()
		s.keeper.dispose()
		await pass(24 * HOUR)
		expect(s.renew).not.toHaveBeenCalled()
	})
})
