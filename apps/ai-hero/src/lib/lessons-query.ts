'use server'

import { requireAttachableBodyVideos } from '@/lib/body-video-authorization'
import { revalidateTag } from 'next/cache'
import { courseBuilderAdapter } from '@/db'
import { requireContentUpdate } from '@/lib/content-edit-guard'
import type { LessonUpdate } from '@/lib/lessons'
import { upsertPostToTypeSense } from '@/lib/typesense-query'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'

import { getLesson } from './lesson-read-query'
import { getErrorMessage, getErrorStack } from './lesson-write-errors'

export async function updateLesson(input: LessonUpdate, revalidate = true) {
	const { session, ability } = await getServerAuthSession()
	const user = session?.user
	if (!user || !ability.can('update', 'Content')) {
		throw new Error('Unauthorized')
	}
	// Per record, not per type (security desk sec-050).
	await requireContentUpdate([input.id])

	// Ensure we have an ID to look up
	const id = input.id
	if (!id) {
		throw new Error('Lesson ID is required for updates')
	}

	const currentLesson = await getLesson(id)

	if (!currentLesson) {
		throw new Error(`Lesson with id ${id} not found.`)
	}

	let lessonSlug = currentLesson.fields.slug

	// Handle both PostUpdate and Lesson formats
	let fieldsToUpdate: Record<string, any> = {}

	// Safely extract fields regardless of input type
	if (input.fields) {
		fieldsToUpdate = input.fields
	}

	// Slugs are intentionally NOT regenerated when the title changes — only an
	// explicit edit to the slug field changes the slug.
	const slugFromInput = input.fields?.slug
	if (slugFromInput && slugFromInput !== currentLesson.fields.slug) {
		lessonSlug = slugFromInput
	}

	const updatedLesson = {
		...currentLesson,
		fields: {
			...currentLesson.fields,
			...fieldsToUpdate,
			slug: lessonSlug,
		},
	}

	await requireAttachableBodyVideos({
		previous: currentLesson.fields,
		changes: updatedLesson.fields,
		ability,
	})

	// Update the lesson
	const updatedResource = courseBuilderAdapter.updateContentResourceFields({
		id: currentLesson.id,
		fields: updatedLesson.fields,
	})

	// Index the lesson in Typesense using the existing post indexing function
	try {
		await upsertPostToTypeSense(updatedLesson, 'save')
		await log.info('lesson.typesense.indexed', {
			lessonId: updatedLesson.id,
			slug: updatedLesson.fields.slug,
			action: 'save',
		})
	} catch (error) {
		await log.error('lesson.typesense.error', {
			lessonId: updatedLesson.id,
			slug: updatedLesson.fields.slug,
			action: 'save',
			error: getErrorMessage(error),
			stack: getErrorStack(error),
		})
	}

	if (revalidate) {
		revalidateTag('lesson', 'max')
		revalidateTag('workshop-navigation', 'max')
	}

	return updatedResource
}

export async function autoUpdateLesson(input: LessonUpdate) {
	return await updateLesson(input, false)
}
