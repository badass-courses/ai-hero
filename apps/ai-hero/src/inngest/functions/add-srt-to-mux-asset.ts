import { env } from '@/env.mjs'
import { signedMuxSrtUrl } from '@/lib/mux-srt-signature'
import { NonRetriableError } from 'inngest'

import { VIDEO_SRT_READY_EVENT } from '@coursebuilder/core/events/video'
import type {
	CoreInngestContext,
	CourseBuilderHandlerInput,
	courseBuilderCoreFunctions,
} from '@coursebuilder/server'
import { addSrtToMuxAssetConfig } from '@coursebuilder/video-processing/functions/add-srt-to-mux-asset'
import {
	addSrtTrackToMuxAsset,
	deleteSrtTrackFromMuxAsset,
	getMuxAsset,
} from '@coursebuilder/video-processing/mux'

type SrtInput = CourseBuilderHandlerInput<
	Pick<CoreInngestContext, 'db' | 'siteRootUrl'>,
	typeof VIDEO_SRT_READY_EVENT
>

// @coursebuilder/video-processing 0.2.0 hardcodes an unsigned URL. Keep the
// upstream function and step IDs so in-flight runs can resume on deploy.
async function addSignedSrtToMuxAsset({
	event,
	step,
	db,
	siteRootUrl,
}: SrtInput) {
	const { videoResourceId } = event.data
	const muxAssetId = await step.run(
		'get the video resource from Sanity',
		async () => {
			const video = await db.getVideoResource(videoResourceId)
			return video?.muxAssetId ?? null
		},
	)
	if (!muxAssetId) return

	const asset = await step.run('get the mux asset', () =>
		getMuxAsset(muxAssetId),
	)
	if (!asset) throw new NonRetriableError('Mux Asset not found')
	if (asset.status === 'errored')
		throw new Error('Mux Asset is in errored state')
	if (asset.status !== 'ready') {
		await step.sleep('wait for 20 seconds', 20_000)
		await step.sendEvent('Re-run After Cool Down', {
			name: VIDEO_SRT_READY_EVENT,
			data: event.data,
		})
		return 'asset not ready yet'
	}

	// Fail before removing a track if signing is misconfigured. On replay the
	// add step gets a fresh URL; never persist it as an Inngest step result.
	const srtUrl = signedMuxSrtUrl({
		secret: env.NEXTAUTH_SECRET,
		siteRootUrl,
		videoResourceId,
	})
	await step.run('delete existing srt track from mux asset', async () => {
		await deleteSrtTrackFromMuxAsset(asset.id)
	})
	await step.run('add srt track to mux asset', async () => {
		const result = await addSrtTrackToMuxAsset({ assetId: asset.id, srtUrl })
		if (!result?.data) throw new Error('Mux SRT upload failed')
	})
	const muxAsset = await step.run('get the updated mux asset', () =>
		getMuxAsset(muxAssetId),
	)
	return { muxAsset }
}

type CoreFunction = (typeof courseBuilderCoreFunctions)[number]

export function withSignedMuxSrt(fn: CoreFunction): CoreFunction {
	return fn.config.id === addSrtToMuxAssetConfig.id
		? { ...fn, handler: addSignedSrtToMuxAsset }
		: fn
}
