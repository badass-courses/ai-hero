import { mergeCourseSyncResourceFields } from '@/course-sync/resource-fields'
import { describe, expect, it, vi } from 'vitest'

import { sanitizeResourcePayload } from './resource-api-sanitizer'
import { selectLessonPlayback } from './signed-playback'

const signedVideo = {
	title: 'Lesson video',
	muxAssetId: 'asset-old',
	muxPlaybackId: 'public-old',
	muxSignedPlaybackId: 'signed-old',
	muxSignedPlaybackAssetId: 'asset-old',
}
const play = (fields: Record<string, unknown>) =>
	selectLessonPlayback({
		resourceId: 'video-1',
		publicPlaybackId: String(fields.muxPlaybackId),
		signedPlaybackId: String(fields.muxSignedPlaybackId),
		signedPlaybackAssetId: String(fields.muxSignedPlaybackAssetId),
		assetId: String(fields.muxAssetId),
		canView: true,
		openLesson: false,
		flag: 'cohort-xdy1m',
		keyId: 'key-1',
		privateKey: 'unused',
		mint: () => ({
			playback: 'v',
			thumbnail: 't',
			storyboard: 's',
			playbackAllowing480p: 'v',
		}),
		log: vi.fn(),
	})?.muxPlaybackId

describe('a video whose Mux asset is replaced', () => {
	it('plays the new video after course sync leaves the old signed id behind', () => {
		expect(play(signedVideo)).toBe('signed-old')
		const synced = mergeCourseSyncResourceFields(
			{
				sourceKind: 'video',
				fields: {
					muxAssetId: 'asset-new',
					muxPlaybackId: 'public-new',
				},
			} as Parameters<typeof mergeCourseSyncResourceFields>[0],
			signedVideo,
		)
		expect(synced.muxSignedPlaybackId).toBe('signed-old')
		expect(play(synced)).toBe('public-new')
	})

	it('plays the new video after any write that sets only the public fields', () => {
		// What the upload pipeline, the resources API and the editors do.
		expect(
			play({
				...signedVideo,
				muxAssetId: 'asset-new',
				muxPlaybackId: 'public-new',
			}),
		).toBe('public-new')
	})
})

describe('resource API payloads', () => {
	it('leave out every playback field, however deep', () => {
		expect(
			sanitizeResourcePayload({
				resources: [{ resource: { id: 'video-1', fields: signedVideo } }],
			}),
		).toEqual({
			resources: [
				{ resource: { id: 'video-1', fields: { title: 'Lesson video' } } },
			],
		})
	})
})
