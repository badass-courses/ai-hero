import 'server-only'

import {
	CRASH_COURSE_PREVIEW,
	isCrashCoursePreview,
} from './crash-course-preview'
import { getExerciseSolution } from './lesson-read-query'
import type { Lesson } from './lessons'

/**
 * The lesson a lesson URL shows a viewer who passed the access check, or null
 * for a 404. The page and the playback renewal both ask here, so a renewal can
 * never hand out a video the page would not play.
 */
export async function resolvePageLesson({
	ability,
	isSolution,
	requestedLesson,
	workshopId,
}: {
	ability: { lessonId?: string; canViewWorkshop: boolean }
	isSolution: boolean
	/** The lesson in the URL. A solution is read through its parent instead. */
	requestedLesson?: Lesson | null
	workshopId?: string
}) {
	const solutionData =
		isSolution && ability.lessonId
			? await getExerciseSolution(ability.lessonId)
			: null
	const lesson = isSolution ? solutionData?.solution : requestedLesson
	if (!lesson) return null
	const problem = solutionData?.lesson

	const preview =
		!ability.canViewWorkshop &&
		isCrashCoursePreview(workshopId, problem ?? lesson)
	// Solution routes authorize the parent lesson. Only its approved walkthrough
	// belongs to the preview, even if a later sync changes the child relation.
	if (preview && problem && lesson.id !== CRASH_COURSE_PREVIEW.solutionId)
		return null
	return { lesson, problem, preview }
}
