import 'server-only'

import { isSignedInForSure } from '@/server/confirmed-session'
import { getAbilityForResource } from '@/utils/get-current-ability-rules'

import { resolvePageLesson } from './lesson-page-lesson'
import { getCachedLesson } from './lesson-read-query'
import { getLessonVideoPlaybackResource } from './lesson-video-query'
import {
	emitSignedPlayback,
	getSignedLessonPlayback,
} from './signed-lesson-playback'
import type { LessonPlayback } from './signed-playback'
import type { RenewalReason } from './signed-playback-events'
import { getCachedMinimalWorkshop } from './workshops-query'

export type LessonPlaybackRenewal =
	| { status: 'ok'; playback: LessonPlayback }
	/** The lesson page would not play this now. Load it to see what it shows. */
	| { status: 'refused' }

/**
 * A fresh pass for a lesson that is already open. The caller names the lesson
 * by its URL, never by a playback id, and goes through the page's own access
 * check and lesson lookup. Throws if any of it cannot be answered: "don't know"
 * must not reach a viewer as "no".
 */
export async function renewLessonPlayback({
	moduleSlug,
	lessonSlug,
	isSolution,
	reason,
}: {
	moduleSlug: string
	lessonSlug: string
	isSolution: boolean
	reason: RenewalReason
}): Promise<LessonPlaybackRenewal> {
	const refuse = (why: string, lessonId?: string) => {
		emitSignedPlayback('video.signed_playback.renewal_refused', {
			reason: why,
			...(lessonId ? { lessonId } : {}),
		})
		return { status: 'refused' } as const
	}
	let ability = await getAbilityForResource(lessonSlug, moduleSlug)
	// The access check sees a viewer whose session could not be read as signed
	// out. Make sure of the session, then ask again.
	if (!ability.canViewLesson && (await isSignedInForSure()))
		ability = await getAbilityForResource(lessonSlug, moduleSlug)
	if (!ability.canViewLesson) return refuse('no_access', ability.lessonId)

	const [workshop, requestedLesson] = await Promise.all([
		getCachedMinimalWorkshop(moduleSlug),
		isSolution ? null : getCachedLesson(lessonSlug),
	])
	const page = await resolvePageLesson({
		ability,
		isSolution,
		requestedLesson,
		workshopId: workshop?.id,
	})
	if (!page) return refuse('no_lesson', ability.lessonId)

	const video = await getLessonVideoPlaybackResource(page.lesson.id)
	const playback =
		video &&
		(await getSignedLessonPlayback({
			moduleSlug,
			lessonSlug,
			lessons: [page.lesson, page.problem],
			video,
		}))
	if (!playback) return refuse('no_video', page.lesson.id)

	emitSignedPlayback('video.signed_playback.renewed', {
		resourceId: video.id,
		reason,
		signed: playback.signed ? 1 : 0,
	})
	return { status: 'ok', playback }
}
