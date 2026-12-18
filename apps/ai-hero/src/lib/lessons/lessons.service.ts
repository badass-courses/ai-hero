import { revalidatePath, revalidateTag } from 'next/cache'
import type { AppAbility } from '@/ability'
import { requireAttachableBodyVideos, type BodyVideoPolicy } from '@/lib/body-video-authorization'
import { courseBuilderAdapter, db } from '@/db'
import {
	contentResource,
	contentResourceResource,
	contentResourceTag,
} from '@/db/schema'
import { contentReadWhere } from '@/lib/content-read-query'
import {
	LessonActionSchema,
	LessonSchema,
	LessonUpdateSchema,
	NewLessonInputSchema,
	type LessonAction,
} from '@/lib/lessons'
import {
	requireAttachableVideo,
	VideoAttachmentForbidden,
} from '@/lib/video-attachment-guard'
import { log } from '@/server/logger'
import {
	canCreateContentDraft,
	canMutateContentDraft,
	canPublishContent,
} from '@/server/pat-scopes'
import { Ability, subject } from '@casl/ability'
import { and, asc, eq, or, sql } from 'drizzle-orm'

import { getResourcePath } from '@coursebuilder/utils/resource-paths'

import { getAllLessons } from '../lesson-read-query'
import {
	deleteLessonFromDatabase,
	writeNewLessonToDatabase,
} from '../lesson-write.server'
import { writeLessonUpdateToDatabase } from '../lesson-update.server'
import {
	deletePostInTypeSense,
	upsertPostToTypeSense,
} from '../typesense-query'
import { getWorkshopsForLesson } from '../workshops-query'

export class LessonError extends Error {
	constructor(
		message: string,
		public statusCode: number = 400,
		public details?: unknown,
	) {
		super(message)
	}
}

export async function getLesson(
	slugOrId: string,
	ability: Ability,
	userId?: string,
) {
	void log.debug('lesson.query', {
		phase: 'start',
		slugOrId,
	})

	const lesson = await db.query.contentResource.findFirst({
		where: and(
			or(
				eq(sql`JSON_EXTRACT (${contentResource.fields}, "$.slug")`, slugOrId),
				eq(contentResource.id, slugOrId),
				eq(contentResource.id, `lesson_${slugOrId.split('~')[1]}`),
			),
			eq(contentResource.type, 'lesson'),
			contentReadWhere(ability, userId),
		),
		with: {
			resources: {
				with: {
					resource: true,
				},
				orderBy: asc(contentResourceResource.position),
			},
			tags: {
				with: {
					tag: true,
				},
				orderBy: asc(contentResourceTag.position),
			},
		},
	})

	if (!lesson) {
		void log.warn('lesson.query.not-found', {
			slugOrId,
		})
		return null
	}

	const lessonParsed = LessonSchema.safeParse(lesson)
	if (!lessonParsed.success) {
		void log.error('lesson.query.error', {
			slugOrId,
			lessonId: lesson.id,
			error: lessonParsed.error.message,
		})
		throw new LessonError(
			'Invalid lesson data in database',
			500,
			lessonParsed.error,
		)
	}

	void log.debug('lesson.query', {
		phase: 'found',
		slugOrId,
		lessonId: lessonParsed.data.id,
	})

	const parentResources = await getWorkshopsForLesson(lessonParsed.data.id)
	void log.debug('lesson.query', {
		phase: 'parent-resources',
		lessonId: lessonParsed.data.id,
		parentResourceCount: parentResources.length,
	})

	return {
		...lessonParsed.data,
		parentResources,
	}
}

// New function that doesn't require session
export async function getLessonById({
	id,
	ability,
}: {
	id: string
	ability: Ability
}) {
	void log.debug('lesson.query', {
		phase: 'get-by-id',
		lessonId: id,
	})
	const lesson = await getLesson(id, ability)

	if (!lesson) {
		void log.warn('lesson.query.not-found', {
			lessonId: id,
		})
		throw new LessonError('Lesson not found', 404)
	}

	if (ability.cannot('read', subject('Content', lesson))) {
		void log.warn('lesson.permission-denied', {
			action: 'read',
			lessonId: id,
		})
		throw new LessonError('Unauthorized', 401)
	}

	void log.debug('lesson.query', {
		phase: 'retrieved',
		lessonId: lesson.id,
	})
	return lesson
}

export async function createLesson({
	data,
	userId,
	ability,
}: {
	data: any
	userId: string
	ability: AppAbility
}) {
	if (!canCreateContentDraft(ability)) {
		throw new LessonError('Forbidden', 403)
	}

	const validatedData = NewLessonInputSchema.safeParse({
		...data,
		createdById: userId,
	})

	if (!validatedData.success) {
		throw new LessonError('Invalid input', 400, validatedData.error)
	}

	const videoResourceId = validatedData.data.videoResourceId || undefined
	try {
		if (videoResourceId) {
			await requireAttachableVideo({ videoResourceId, ability })
		}
		const lesson = await writeNewLessonToDatabase({
			title: validatedData.data.title,
			videoResourceId,
			lessonType: validatedData.data.lessonType,
			createdById: userId,
		})

		// Index in TypeSense
		try {
			void log.debug('lesson.create.typesense.start', {
				lessonId: lesson.id,
			})
			await upsertPostToTypeSense(lesson, 'save')
			void log.info('lesson.create.typesense.success', {
				lessonId: lesson.id,
			})
		} catch (error) {
			void log.warn('lesson.create.typesense.failed', {
				lessonId: lesson.id,
				error: error instanceof Error ? error.message : String(error),
			})
			// Continue even if TypeSense indexing fails
		}

		return lesson
	} catch (error) {
		if (error instanceof VideoAttachmentForbidden) {
			throw new LessonError('Forbidden', 403)
		}
		throw new LessonError('Failed to create lesson', 500, error)
	}
}

export async function getLessons({
	userId,
	ability,
	slug,
}: {
	userId?: string
	ability: Ability
	slug?: string | null
}) {
	if (slug) {
		void log.debug('lesson.query', {
			phase: 'get-by-slug',
			slugOrId: slug,
		})
		const lesson = await getLesson(slug, ability, userId)

		if (!lesson) {
			void log.warn('lesson.query.not-found', {
				slugOrId: slug,
			})
			throw new LessonError('Lesson not found', 404)
		}

		if (ability.cannot('read', subject('Content', lesson))) {
			void log.warn('lesson.permission-denied', {
				action: 'read',
				lessonId: lesson.id,
				slugOrId: slug,
			})
			throw new LessonError('Unauthorized', 401)
		}

		void log.debug('lesson.query', {
			phase: 'retrieved',
			lessonId: lesson.id,
			slugOrId: slug,
		})
		return lesson
	}

	if (ability.cannot('read', 'Content')) {
		throw new LessonError('Unauthorized', 401)
	}

	// This is the content-tool inventory, not the learner's workshop outline.
	// A contextual read grant does not grant an inventory read of that record.
	const inventoryRead = ability
		.rulesFor('read', 'Content')
		.find((rule) => !rule.conditions)
	const lessons = await getAllLessons()
	return lessons.filter((lesson) => {
		const record = subject('Content', lesson)
		if (ability.relevantRuleFor('read', record)?.inverted) return false
		return Boolean(inventoryRead && !inventoryRead.inverted) || ability.can('update', record)
	})
}

export async function updateLesson({
	id,
	data,
	action,
	userId,
	ability,
	bodyVideoPolicy,
}: {
	id: string
	data: unknown
	action: unknown
	userId: string
	ability: Ability
	bodyVideoPolicy: BodyVideoPolicy
}) {
	void log.info('lesson.update.start', {
		lessonId: id,
		requestedAction: typeof action === 'string' ? action : undefined,
		userId,
		dataKeys: data ? Object.keys(data as object) : [],
	})

	const actionResult = LessonActionSchema.safeParse(action || 'save')
	if (!actionResult.success) {
		void log.error('lesson.update.invalid-action', {
			lessonId: id,
			requestedAction: typeof action === 'string' ? action : undefined,
			userId,
			error: actionResult.error.message,
		})
		throw new LessonError('Invalid action', 400, actionResult.error)
	}

	void log.debug('lesson.update.fetch', {
		lessonId: id,
		action: actionResult.data,
		userId,
	})
	const originalLesson = await getLesson(id, ability, userId)
	if (!originalLesson) {
		void log.warn('lesson.update.not-found', {
			lessonId: id,
			action: actionResult.data,
			userId,
		})
		throw new LessonError('Lesson not found', 404)
	}

	void log.debug('lesson.update.permission-check', {
		lessonId: id,
		action: actionResult.data,
		userId,
	})
	const canApplyAction =
		actionResult.data === 'publish'
			? canPublishContent(ability, originalLesson)
			: actionResult.data === 'save'
				? canMutateContentDraft(ability, originalLesson)
				: ability.can('manage', subject('Content', originalLesson))
	if (!canApplyAction) {
		void log.warn('lesson.permission-denied', {
			userId,
			lessonId: id,
			action: actionResult.data,
		})
		throw new LessonError('Forbidden', 403)
	}

	if (
		actionResult.data === 'save' &&
		ability.can('update', 'ContentDraft') &&
		ability.cannot('manage', subject('Content', originalLesson)) &&
		(data as { fields?: { state?: unknown } } | null)?.fields?.state !==
			undefined
	) {
		throw new LessonError(
			'Forbidden: use content:publish for state changes',
			403,
		)
	}

	// Handle state transitions for all actions
	const getNewState = (
		action: LessonAction,
	): 'draft' | 'published' | 'archived' | 'deleted' => {
		switch (action) {
			case 'publish':
				return 'published'
			case 'unpublish':
				return 'draft'
			case 'archive':
				return 'archived'
			default:
				return originalLesson.fields.state
		}
	}

	// For state-changing actions, use current lesson data with updated state
	const isStateChange = ['publish', 'unpublish', 'archive'].includes(
		actionResult.data,
	)
	const updateData = isStateChange
		? {
				id,
				fields: {
					...originalLesson.fields,
					state: getNewState(actionResult.data),
				},
			}
		: data

	void log.debug('lesson.update.validate', {
		lessonId: id,
		action: actionResult.data,
		isStateChange,
		newState: isStateChange ? getNewState(actionResult.data) : undefined,
	})

	const validatedData = LessonUpdateSchema.safeParse(updateData)
	if (!validatedData.success) {
		void log.error('lesson.update.invalid-data', {
			lessonId: id,
			action: actionResult.data,
			error: validatedData.error.message,
		})
		throw new LessonError('Invalid input', 400, validatedData.error)
	}

	try {
		await requireAttachableBodyVideos({
			previous: originalLesson.fields,
			changes: validatedData.data.fields,
			...bodyVideoPolicy,
		})
		void log.info('lesson.update.write', {
			lessonId: id,
			action: actionResult.data,
			fieldCount: Object.keys(validatedData.data?.fields || {}).length,
		})

		const result = await writeLessonUpdateToDatabase({
			currentLesson: originalLesson,
			lessonUpdate: validatedData.data,
			action: actionResult.data,
			updatedById: userId,
		})

		// Update in TypeSense
		try {
			void log.debug('lesson.update.typesense.start', {
				lessonId: result.id,
				action: actionResult.data,
			})
			await upsertPostToTypeSense(result, actionResult.data)
			void log.info('lesson.update.typesense.success', {
				lessonId: result.id,
				action: actionResult.data,
			})
		} catch (error) {
			void log.warn('lesson.update.typesense.failed', {
				lessonId: result.id,
				action: actionResult.data,
				error: error instanceof Error ? error.message : String(error),
			})
			// Continue even if TypeSense update fails
		}

		void log.info('lesson.update.success', {
			lessonId: result.id,
			action: actionResult.data,
			newState: result.fields.state,
		})
		void log.debug('lesson.update.revalidate', {
			lessonId: result.id,
			path: `/${result.fields.slug}`,
		})

		void log.debug('lesson.update.parent-resources.fetch', {
			lessonId: result.id,
		})
		let parentResources = null
		parentResources = await getWorkshopsForLesson(result.id)
		void log.debug('lesson.update.parent-resources.found', {
			lessonId: result.id,
			parentResourceCount: parentResources.length,
		})
		if (parentResources.length > 0) {
			const lessonPath = getResourcePath('lesson', result.fields.slug, 'view', {
				parentType: parentResources[0]?.type as string,
				parentSlug: parentResources[0]?.fields?.slug as string,
			})
			void log.debug('lesson.update.revalidate', {
				lessonId: result.id,
				path: lessonPath,
			})
			revalidatePath(lessonPath)
		}

		// Revalidate workshop navigation tag
		void log.debug('lesson.update.revalidate-tag', {
			lessonId: result.id,
			tag: 'workshop-navigation',
		})
		revalidateTag('workshop-navigation', 'max')

		return result
	} catch (error: any) {
		void log.error('lesson.update.error', {
			lessonId: id,
			action: actionResult.data,
			error: error instanceof Error ? error.message : String(error),
		})
		if (error instanceof VideoAttachmentForbidden) {
			throw new LessonError('Forbidden', 403)
		}
		throw new LessonError('Failed to update lesson', 500, error)
	}
}

export async function deleteLesson({
	id,
	ability,
}: {
	id: string
	ability: Ability
}) {
	if (!id) {
		throw new LessonError('Missing lesson ID', 400)
	}

	const lessonToDelete = await courseBuilderAdapter.getContentResource(id)
	if (!lessonToDelete) {
		throw new LessonError('Lesson not found', 404)
	}

	if (ability.cannot('delete', subject('Content', lessonToDelete))) {
		throw new LessonError('Forbidden', 403)
	}

	try {
		// Delete from database
		await deleteLessonFromDatabase(id)

		// Delete from TypeSense
		try {
			void log.debug('lesson.delete.typesense.start', {
				lessonId: id,
			})
			await deletePostInTypeSense(id)
			void log.info('lesson.delete.typesense.success', {
				lessonId: id,
			})
		} catch (error) {
			void log.warn('lesson.delete.typesense.failed', {
				lessonId: id,
				error: error instanceof Error ? error.message : String(error),
			})
			// Continue even if TypeSense deletion fails
		}

		void log.debug('lesson.delete.revalidate', {
			lessonId: id,
			path: `/${lessonToDelete.fields?.slug}`,
		})
		revalidatePath(`/${lessonToDelete.fields?.slug}`)

		return { message: 'Lesson deleted successfully' }
	} catch (error) {
		throw new LessonError('Failed to delete lesson', 500, error)
	}
}
