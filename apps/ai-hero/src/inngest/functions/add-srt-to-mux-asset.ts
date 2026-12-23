import { signedMuxSrtUrl } from '@/lib/mux-srt-signature'
import { NonRetriableError } from 'inngest'
import { z } from 'zod'

import { VIDEO_SRT_READY_EVENT } from '@coursebuilder/core/events/video'
import type {
	CoreInngestContext,
	CourseBuilderHandlerInput,
	courseBuilderCoreFunctions,
} from '@coursebuilder/server'
import { addSrtToMuxAssetConfig } from '@coursebuilder/video-processing/functions/add-srt-to-mux-asset'
import { muxRequestHeaders } from '@coursebuilder/video-processing/mux'

type SrtInput = CourseBuilderHandlerInput<
	Pick<CoreInngestContext, 'db' | 'siteRootUrl'>,
	typeof VIDEO_SRT_READY_EVENT
>

// The package drops track status on read, hardcodes the name "English" on
// create, and deletes the first text track. Use its auth, not those helpers.
const assetResponse = z.object({
	data: z.object({
		id: z.string(),
		status: z.string(),
		tracks: z
			.array(
				z.object({
					id: z.string(),
					type: z.string(),
					status: z.string().nullish(),
					name: z.string().nullish(),
					language_code: z.string().nullish(),
					passthrough: z.string().nullish(),
				}),
			)
			.nullish(),
	}),
})
const trackResponse = z.object({ data: z.object({ id: z.string().min(1) }) })

async function mux(
	url: string,
	method: 'GET' | 'POST' | 'DELETE',
	body?: string,
) {
	const response = await fetch(url, {
		method,
		body,
		headers: muxRequestHeaders,
		cache: 'no-store',
		signal: AbortSignal.timeout(15_000),
	})
	if (method === 'GET' && response.status === 404)
		throw new NonRetriableError('Mux Asset not found')
	if (method === 'DELETE' && response.status === 404) return
	if (!response.ok)
		throw new Error(`Mux SRT ${method} failed: ${response.status}`)
	if (method !== 'DELETE') return response.json() as Promise<unknown>
}

async function readAsset(url: string, id: string) {
	const { data } = assetResponse.parse(await mux(url, 'GET'))
	if (data.id !== id) throw new Error('Unexpected Mux asset ID')
	return data
}

// Preserve the registered function ID but never consume a memoized result
// from the package's delete-first workflow. Each v2 step has a fresh ID.
async function addSignedSrtToMuxAsset({
	event,
	step,
	db,
	siteRootUrl,
}: SrtInput) {
	const video = await step.run('srt-v2-load-video', async () => {
		const row = await db.getVideoResource(event.data.videoResourceId)
		return row?.muxAssetId ? { id: row.id, assetId: row.muxAssetId } : null
	})
	if (!video) return
	const assetUrl = `https://api.mux.com/video/v1/assets/${encodeURIComponent(video.assetId)}`
	const asset = await step.run('srt-v2-load-asset', () =>
		readAsset(assetUrl, video.assetId),
	)
	if (asset.status === 'errored')
		throw new Error('Mux Asset is in errored state')
	if (asset.status !== 'ready') {
		await step.sleep('srt-v2-wait-for-asset', 20_000)
		await step.sendEvent('srt-v2-requeue', {
			name: VIDEO_SRT_READY_EVENT,
			data: event.data,
		})
		return 'asset not ready yet'
	}

	const tracks = asset.tracks ?? []
	const old = tracks.find(
		(t) =>
			t.type === 'text' &&
			t.language_code === 'en-US' &&
			t.passthrough === 'English' &&
			t.status === 'ready',
	)
	const replacement = await step.run('srt-v2-create-track', async () => {
		// Mux requires distinct text track names, including during replacement.
		const taken = new Set(
			tracks.filter((t) => t.type === 'text').map((t) => t.name),
		)
		let name = 'English'
		for (let i = 1; taken.has(name); i++)
			name = i === 1 ? 'English (CC)' : `English (CC ${i})`
		const body = JSON.stringify({
			url: signedMuxSrtUrl({ siteRootUrl, videoResourceId: video.id }),
			type: 'text',
			text_type: 'subtitles',
			closed_captions: true,
			language_code: 'en-US',
			name,
			passthrough: 'English',
		})
		const { data } = trackResponse.parse(
			await mux(`${assetUrl}/tracks`, 'POST', body),
		)
		if (tracks.some((track) => track.id === data.id))
			throw new Error('Mux returned an existing track ID')
		return data.id
	})

	const remove = (id: string) =>
		mux(`${assetUrl}/tracks/${encodeURIComponent(id)}`, 'DELETE')
	// Mux accepts the URL before it fetches it. Only this new ID reaching
	// ready permits retirement of the old captions. A timeout leaves both.
	for (let i = 0; i < 12; i++) {
		await step.sleep(`srt-v2-wait-${i}`, 10_000)
		const status = await step.run(`srt-v2-check-${i}`, async () => {
			const current = await readAsset(assetUrl, video.assetId)
			return (
				current.tracks?.find(
					(track) => track.id === replacement && track.type === 'text',
				)?.status ?? null
			)
		})
		if (status === 'errored') {
			await step.run('srt-v2-remove-errored', () => remove(replacement))
			throw new NonRetriableError('Mux SRT replacement errored')
		}
		if (status === 'ready') {
			if (old) await step.run('srt-v2-retire-previous', () => remove(old.id))
			return { trackId: replacement }
		}
	}
	throw new NonRetriableError('Mux SRT readiness timed out')
}

type CoreFunction = (typeof courseBuilderCoreFunctions)[number]

export function withSignedMuxSrt(fn: CoreFunction): CoreFunction {
	return fn.config.id === addSrtToMuxAssetConfig.id
		? { ...fn, handler: addSignedSrtToMuxAsset }
		: fn
}
