import { env } from '@/env.mjs'
import { verifyMuxSrtUrl } from '@/lib/mux-srt-signature'
import { afterEach, expect, it, vi } from 'vitest'

import { VIDEO_SRT_READY_EVENT } from '@coursebuilder/core/events/video'
import { courseBuilderCoreFunctions } from '@coursebuilder/server'

import { withSignedMuxSrt } from './add-srt-to-mux-asset'

const mux = vi.hoisted(() => ({
	getMuxAsset: vi.fn(),
	deleteSrtTrackFromMuxAsset: vi.fn(),
	addSrtTrackToMuxAsset: vi.fn(),
}))
vi.mock('@coursebuilder/video-processing/mux', () => mux)

afterEach(() => {
	vi.clearAllMocks()
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

it('replaces just the package SRT handler and gives Mux a verifiable 24-hour URL', async () => {
	vi.useFakeTimers()
	vi.stubGlobal(
		'fetch',
		vi.fn().mockRejectedValue(new Error('Unexpected network call')),
	)
	const functions = courseBuilderCoreFunctions.map(withSignedMuxSrt)
	const replaced = functions.filter(
		(fn, i) => fn !== courseBuilderCoreFunctions[i],
	)
	expect(replaced).toHaveLength(1)
	const [upload] = replaced
	expect(upload?.config.id).toBe('add-srt-mux-asset')
	expect(upload?.trigger.event).toBe(VIDEO_SRT_READY_EVENT)

	const siteRootUrl = 'https://example.test'
	const videoResourceId = 'video+1'
	mux.getMuxAsset.mockResolvedValue({ id: 'asset-1', status: 'ready' })
	mux.addSrtTrackToMuxAsset.mockResolvedValue({ data: { id: 'track-1' } })
	await upload?.handler({
		siteRootUrl,
		event: { name: VIDEO_SRT_READY_EVENT, data: { videoResourceId } },
		db: { getVideoResource: async () => ({ muxAssetId: 'asset-1' }) },
		step: { run: (_name: string, run: () => Promise<unknown>) => run() },
	})
	expect(mux.deleteSrtTrackFromMuxAsset).toHaveBeenCalledWith('asset-1')
	expect(mux.addSrtTrackToMuxAsset).toHaveBeenCalledOnce()
	const [{ assetId, srtUrl }] = mux.addSrtTrackToMuxAsset.mock.calls[0]!
	expect(assetId).toBe('asset-1')
	const url = new URL(srtUrl)
	expect(url.origin).toBe(siteRootUrl)
	expect(url.pathname).toBe('/api/coursebuilder/srt/internal')
	expect(url.searchParams.get('videoResourceId')).toBe(videoResourceId)
	expect(verifyMuxSrtUrl(env.NEXTAUTH_SECRET, url)).toBe(true)
	vi.advanceTimersByTime(24 * 60 * 60 * 1000)
	expect(verifyMuxSrtUrl(env.NEXTAUTH_SECRET, url)).toBe(false)
})
