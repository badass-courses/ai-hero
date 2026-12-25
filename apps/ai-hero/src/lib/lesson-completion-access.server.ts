import 'server-only'

import { db } from '@/db'
import { contentResource, contentResourceResource } from '@/db/schema'
import { isSignedInForSure } from '@/server/confirmed-session'
import { log } from '@/server/logger'
import { redactedErrorMessage } from '@/server/logger-utils'
import { getAbilityForResource } from '@/utils/get-current-ability-rules'
import { and, eq, inArray, or } from 'drizzle-orm'
import { alias } from 'drizzle-orm/mysql-core'

/** The types a certificate counts. Anything else is only a reader's own mark. */
const COUNTED_TYPES = ['lesson', 'exercise']

/**
 * The workshops that hold a lesson, directly or one level down (in a section,
 * or as the exercise of a lesson): the depth a certificate counts.
 * `null` when the resource is not a lesson.
 */
export async function getWorkshopsHoldingLesson(resourceId: string) {
	const lesson = await db.query.contentResource.findFirst({
		where: and(
			eq(contentResource.id, resourceId),
			inArray(contentResource.type, COUNTED_TYPES),
		),
		columns: { id: true },
	})
	if (!lesson) return null

	const inner = alias(contentResourceResource, 'inner_link')
	const outer = alias(contentResourceResource, 'outer_link')
	const rows = await db
		.selectDistinct({ id: contentResource.id })
		.from(inner)
		.leftJoin(outer, eq(outer.resourceId, inner.resourceOfId))
		.innerJoin(
			contentResource,
			and(
				or(
					eq(contentResource.id, inner.resourceOfId),
					eq(contentResource.id, outer.resourceOfId),
				),
				eq(contentResource.type, 'workshop'),
			),
		)
		.where(eq(inner.resourceId, lesson.id))
	return { lessonId: lesson.id, workshopIds: rows.map((row) => row.id) }
}

/**
 * May the signed-in viewer mark this complete? A workshop's lesson has to open
 * for them in at least one workshop that holds it, by the lesson page's own
 * check. Everything else is theirs to mark.
 *
 * If the check itself fails the answer is yes: a learner who finished a lesson
 * must not lose it because a lookup broke.
 */
export async function canCompleteLesson(resourceId: string): Promise<boolean> {
	try {
		const held = await getWorkshopsHoldingLesson(resourceId)
		if (!held?.workshopIds.length) return true

		const opens = async () => {
			for (const workshopId of held.workshopIds) {
				const ability = await getAbilityForResource(held.lessonId, workshopId)
				if (ability.canViewLesson) return true
			}
			return false
		}
		if (await opens()) return true
		// The access check sees a viewer whose session could not be read as signed
		// out. Make sure of the session, then ask again.
		return (await isSignedInForSure()) ? await opens() : false
	} catch (error) {
		void log.warn('progress.access_check_failed', {
			resourceId,
			error: redactedErrorMessage(error),
		})
		return true
	}
}
