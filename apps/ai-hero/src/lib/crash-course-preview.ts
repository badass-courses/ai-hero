// A single synced exercise. Keep the section paid and leave sync-owned metadata
// untouched. Both the fresh workshop tree and the public sidebar check placement.
export const CRASH_COURSE_PREVIEW = {
	workshopId: 'workshop-2ozd9',
	lessonId: 'sync_lesson_2c0f57a981f95464f6b5cc24',
	solutionId: 'solution_6efdd5ecd603',
	courseHref: '/workshops/ai-coding-crash-course#buy',
} as const

export function isCrashCoursePreview(
	workshopId: string | undefined,
	lesson?: { id: string; type: string } | null,
) {
	return (
		workshopId === CRASH_COURSE_PREVIEW.workshopId &&
		lesson?.type === 'lesson' &&
		lesson.id === CRASH_COURSE_PREVIEW.lessonId
	)
}
