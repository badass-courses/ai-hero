import 'server-only'

import { courseBuilderAdapter, db } from '@/db'
import { contentResource, contentResourceResource } from '@/db/schema'
import { log } from '@/server/logger'
import { and, asc, eq } from 'drizzle-orm'

import { getLesson } from './lesson-read-query'
import {
	formatZodError,
	getErrorMessage,
	getErrorStack,
} from './lesson-write-errors'
import { LessonSchema, type Lesson, type LessonUpdate } from './lessons'
import { upsertPostToTypeSense } from './typesense-query'

export async function writeLessonUpdateToDatabase(input: {
	currentLesson?: Lesson
	lessonUpdate: LessonUpdate
	action: 'save' | 'publish' | 'unpublish' | 'archive'
	updatedById: string
}) {
	const {
		currentLesson = await getLesson(input.lessonUpdate.id),
		lessonUpdate,
		action = 'save',
		updatedById,
	} = input

	await log.info('lesson.update', {
		stage: 'start',
		lessonId: lessonUpdate.id,
		action,
		updatedById,
		hasCurrentLesson: !!currentLesson,
		updatedFields: lessonUpdate.fields ? Object.keys(lessonUpdate.fields) : [],
		slug: currentLesson?.fields.slug,
	})

	if (!currentLesson) {
		await log.error('lesson.update.error', {
			lessonId: lessonUpdate.id,
			action,
			updatedById,
			error: 'Current lesson not found',
		})
		throw new Error(`Lesson with id ${input.lessonUpdate.id} not found.`)
	}

	if (lessonUpdate.fields?.title === '') {
		await log.error('lesson.update.error', {
			lessonId: lessonUpdate.id,
			slug: currentLesson.fields.slug,
			action,
			updatedById,
			error: 'Title is required for update',
		})
		throw new Error('Title is required')
	}

	// Slugs are intentionally NOT regenerated when the title changes — only an
	// explicit edit to the slug field changes the slug.
	let lessonSlug = currentLesson.fields.slug

	if (
		lessonUpdate.fields?.slug &&
		lessonUpdate.fields.slug !== currentLesson.fields.slug
	) {
		lessonSlug = lessonUpdate.fields.slug
		await log.info('lesson.update', {
			stage: 'slug.manual',
			lessonId: currentLesson.id,
			slug: lessonSlug,
			previousSlug: currentLesson.fields.slug,
			action,
			updatedById,
		})
	}

	try {
		await log.debug('lesson.update', {
			stage: 'db.update.start',
			lessonId: currentLesson.id,
			slug: lessonSlug,
			action,
			updatedById,
		})
		await courseBuilderAdapter.updateContentResourceFields({
			id: currentLesson.id,
			fields: {
				...currentLesson.fields,
				...lessonUpdate.fields,
				slug: lessonSlug,
			},
		})
		await log.info('lesson.update', {
			stage: 'db.update.complete',
			lessonId: currentLesson.id,
			slug: lessonSlug,
			action,
			updatedById,
		})
	} catch (error) {
		await log.error('lesson.update.error', {
			lessonId: currentLesson.id,
			slug: lessonSlug,
			action,
			updatedById,
			error: getErrorMessage(error),
			stack: getErrorStack(error),
		})
		throw error
	}

	await log.debug('lesson.update', {
		stage: 'fetch.updated',
		lessonId: currentLesson.id,
		slug: lessonSlug,
		action,
		updatedById,
	})
	const updatedLessonRaw = await db.query.contentResource.findFirst({
		where: and(
			eq(contentResource.id, currentLesson.id),
			eq(contentResource.type, 'lesson'),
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
			},
		},
	})

	await log.debug('lesson.update', {
		stage: 'validate.updated',
		lessonId: currentLesson.id,
		slug: lessonSlug,
		action,
		updatedById,
	})
	const updatedLesson = LessonSchema.safeParse(updatedLessonRaw)

	if (!updatedLesson.success) {
		await log.error('lesson.parse.error', {
			lessonId: currentLesson.id,
			slug: lessonSlug,
			action,
			error: formatZodError(updatedLesson.error),
			source: 'writeLessonUpdateToDatabase',
		})
		throw new Error(`Invalid lesson data after update for ${currentLesson.id}`)
	}

	if (!updatedLesson.data) {
		await log.error('lesson.update.error', {
			lessonId: currentLesson.id,
			slug: lessonSlug,
			action,
			updatedById,
			error: 'Updated lesson not found',
		})
		throw new Error(
			`Lesson with id ${currentLesson.id} not found after update.`,
		)
	}

	// Index the lesson in Typesense
	try {
		await log.debug('lesson.update', {
			stage: 'typesense.upsert.start',
			lessonId: updatedLesson.data.id,
			slug: updatedLesson.data.fields.slug,
			action,
			updatedById,
		})
		await upsertPostToTypeSense(updatedLesson.data, action)
		await log.info('lesson.typesense.indexed', {
			lessonId: updatedLesson.data.id,
			slug: updatedLesson.data.fields.slug,
			action,
		})
	} catch (error) {
		await log.error('lesson.typesense.error', {
			lessonId: updatedLesson.data.id,
			slug: updatedLesson.data.fields.slug,
			action,
			error: getErrorMessage(error),
			stack: getErrorStack(error),
		})
		// Don't rethrow - let the lesson update succeed even if TypeSense fails
	}

	return updatedLesson.data
}
