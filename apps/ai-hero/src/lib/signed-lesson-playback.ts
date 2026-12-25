import 'server-only'

import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import {
	getAbilityForResource,
	getRequestWorkshopAccessTree,
} from '@/utils/get-current-ability-rules'

import {
	selectLessonPlayback,
	signedPlaybackEnabled,
	signedPlaybackTestUser,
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

/**
 * Is the signed-in viewer the hand test's account? Reads the session only while
 * a test is set up, and the page has already read it for this request.
 */
async function isTestViewer() {
	const testUser = signedPlaybackTestUser(
		process.env.AIH_SIGNED_PLAYBACK_TEST_USER,
	)
	if (!testUser) return false
	try {
		const { session } = await getServerAuthSession()
		return session?.user?.id === testUser
	} catch {
		return false
	}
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
	if (!video.muxSignedPlaybackId) return unsigned
	const testViewer = await isTestViewer()
	if (!testViewer && !signedPlaybackEnabled(flag)) return unsigned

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
			testViewer,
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
