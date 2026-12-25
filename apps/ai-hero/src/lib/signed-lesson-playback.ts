import 'server-only'

import { log } from '@/server/logger'
import {
	getAbilityForResource,
	getRequestWorkshopAccessTree,
} from '@/utils/get-current-ability-rules'

import {
	selectLessonPlayback,
	signedPlaybackEnabled,
	type LessonPlayback,
} from './signed-playback'
import { publicWorkshopLessonIds } from './workshop-access-tree'

/** Telemetry must not be able to break playback. */
export function emitSignedPlayback(
	event: string,
	data: Record<string, string | number>,
) {
	try {
		void log.info(event, data).catch(() => {})
	} catch {}
}

/** Not a server action and never cached: authorization and tokens are per request. */
export async function getSignedLessonPlayback({
	moduleSlug,
	lessonSlug,
	lessons,
	video,
}: {
	/** The page's URL params: a solution's lessonSlug is its parent lesson's. */
	moduleSlug: string
	lessonSlug: string
	/** What the page loaded: the lesson, and the parent of a solution. */
	lessons: (
		| {
				fields?: {
					visibility?: string | null
					thumbnailTime?: number | null
				} | null
		  }
		| null
		| undefined
	)[]
	video: {
		id: string
		muxPlaybackId?: string | null
		muxAssetId?: string | null
		muxSignedPlaybackId?: string | null
		muxSignedPlaybackAssetId?: string | null
	}
}): Promise<LessonPlayback | null> {
	const publicPlaybackId = video.muxPlaybackId
	if (!publicPlaybackId) return null
	const unsigned = { muxPlaybackId: publicPlaybackId }
	const flag = process.env.AIH_SIGNED_PLAYBACK_RESOURCES
	// The operator script writes signed ids only to lessons in the pilot, so a
	// stored id is the scope. No tree search here.
	if (!signedPlaybackEnabled(flag) || !video.muxSignedPlaybackId)
		return unsigned

	// Reuse the exact lesson gate, not a separate purchase or membership rule.
	// The page already resolved it: this is the request's cached answer.
	const { canViewLesson, lessonId } = await getAbilityForResource(
		lessonSlug,
		moduleSlug,
	)
	if (!canViewLesson) return null
	try {
		// The same tree the gate just read, from the same request cache.
		const workshop = await getRequestWorkshopAccessTree(moduleSlug)
		if (!workshop) return unsigned
		return selectLessonPlayback({
			resourceId: video.id,
			publicPlaybackId,
			signedPlaybackId: video.muxSignedPlaybackId,
			signedPlaybackAssetId: video.muxSignedPlaybackAssetId,
			assetId: video.muxAssetId,
			canView: canViewLesson,
			openLesson:
				lessons.some((lesson) => lesson?.fields?.visibility === 'public') ||
				Boolean(
					lessonId && publicWorkshopLessonIds(workshop).includes(lessonId),
				),
			// The poster the player asks for: that of the lesson on the page.
			thumbnailTime: Number(lessons[0]?.fields?.thumbnailTime) || 0,
			flag,
			keyId: process.env.MUX_SIGNING_KEY_ID,
			privateKey: process.env.MUX_SIGNING_KEY_PRIVATE,
			log: emitSignedPlayback,
		})
	} catch {
		emitSignedPlayback('video.signed_playback.fallback', {
			resourceId: video.id,
			reason: 'scope_lookup_failed',
		})
		return unsigned
	}
}
