'use server'

import { revalidateTag } from 'next/cache'
import { courseBuilderAdapter, db, type DbExecutor } from '@/db'
import { contentResource, contentResourceResource } from '@/db/schema'
import { requireContentUpdate } from '@/lib/content-edit-guard'
import {
	LessonSchema,
	NewLessonInputSchema,
	type LessonUpdate,
	type NewLessonInput,
} from '@/lib/lessons'
import { upsertPostToTypeSense } from '@/lib/typesense-query'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { guid } from '@coursebuilder/utils/guid'
import slugify from '@sindresorhus/slugify'
import { and, asc, eq, like, or } from 'drizzle-orm'
import { z } from 'zod'

import { last } from '@coursebuilder/nodash'

import { getLesson } from './lesson-read-query'
import {
	invalidateLessonTranscript,
	lessonTranscriptTag,
} from './lesson-transcript-cache'
import {
	formatZodError,
	getErrorMessage,
	getErrorStack,
} from './lesson-write-errors'
import { Lesson } from './lessons'

export const addVideoResourceToLesson = async ({
	videoResourceId,
	lessonId,
}: {
	videoResourceId: string
	lessonId: string
}) => {
	const { session, ability } = await getServerAuthSession()
	const user = session?.user

	if (!user || !ability.can('create', 'Content')) {
		throw new Error('Unauthorized')
	}

	const videoResource = await db.query.contentResource.findFirst({
		where: and(
			eq(contentResource.id, videoResourceId),
			eq(contentResource.type, 'videoResource'),
		),
		with: {
			resources: true,
		},
	})

	const lesson = await db.query.contentResource.findFirst({
		where: and(
			like(contentResource.id, `%${last(lessonId.split('-'))}%`),
			or(
				eq(contentResource.type, 'lesson'),
				eq(contentResource.type, 'exercise'),
				eq(contentResource.type, 'solution'),
			),
		),
		with: {
			resources: true,
		},
	})

	if (!lesson) {
		throw new Error(`Lesson with id ${lessonId} not found`)
	}

	if (!videoResource) {
		throw new Error(`Video Resource with id ${videoResourceId} not found`)
	}

	await db.insert(contentResourceResource).values({
		resourceOfId: lesson.id,
		resourceId: videoResource.id,
		position: lesson.resources.length,
	})
	invalidateLessonTranscript(lessonTranscriptTag(lesson.id))

	return db.query.contentResourceResource.findFirst({
		where: and(
			eq(contentResourceResource.resourceOfId, lesson.id),
			eq(contentResourceResource.resourceId, videoResource.id),
		),
		with: {
			resource: true,
		},
	})
}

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

export async function executeLessonCreationSideEffects(lesson: Lesson) {
	try {
		await log.debug('lesson.typesense.index', {
			lessonId: lesson.id,
			slug: lesson.fields.slug,
			action: 'save',
		})
		await upsertPostToTypeSense(lesson, 'save')
		await log.info('lesson.typesense.indexed', {
			lessonId: lesson.id,
			slug: lesson.fields.slug,
			action: 'save',
		})
	} catch (error) {
		await log.error('lesson.typesense.error', {
			lessonId: lesson.id,
			slug: lesson.fields.slug,
			action: 'save',
			error: getErrorMessage(error),
			stack: getErrorStack(error),
		})
		// Continue even if TypeSense indexing fails
	}
}

export async function writeNewLessonToDatabase(
	input: NewLessonInput,
	options?: {
		tx?: DbExecutor
		deferSideEffects?: boolean
	},
): Promise<Lesson> {
	try {
		await log.debug('lesson.create', {
			stage: 'validate.start',
			slug: input.title ? slugify(input.title) : undefined,
			videoResourceId: input.videoResourceId,
		})
		const validatedInput = NewLessonInputSchema.parse(input)
		const { title, videoResourceId, lessonType, createdById } = validatedInput
		await log.debug('lesson.create', {
			stage: 'validate.success',
			slug: slugify(title),
			videoResourceId,
			lessonType,
			createdById,
		})

		const lessonGuid = guid()
		const newLessonId = `lesson_${lessonGuid}`
		const lessonSlug = `${slugify(title)}~${lessonGuid}`
		await log.info('lesson.create', {
			stage: 'initialized',
			lessonId: newLessonId,
			slug: lessonSlug,
			videoResourceId,
			lessonType,
			createdById,
		})

		// Step 1: Get video resource if needed
		let videoResource = null
		if (videoResourceId) {
			await log.debug('lesson.create', {
				stage: 'video.fetch.start',
				lessonId: newLessonId,
				slug: lessonSlug,
				videoResourceId,
			})
			videoResource =
				await courseBuilderAdapter.getVideoResource(videoResourceId)
			await log.debug('lesson.create', {
				stage: 'video.fetch.complete',
				lessonId: newLessonId,
				slug: lessonSlug,
				videoResourceId: videoResource?.id ?? videoResourceId,
			})
		}

		try {
			const createLessonInContext = async (txContext: any) => {
				// Step 2: Create the core lesson
				await log.debug('lesson.create', {
					stage: 'core.start',
					lessonId: newLessonId,
					slug: lessonSlug,
					videoResourceId,
				})
				const createdLesson = await createCoreLesson({
					newLessonId,
					title,
					lessonGuid,
					lessonType,
					createdById,
					tx: txContext, // Pass transaction context
				})
				await log.info('lesson.create', {
					stage: 'core.created',
					lessonId: createdLesson.id,
					slug: createdLesson.fields.slug,
					videoResourceId,
				})

				// Step 3: Link video resource if provided
				if (videoResourceId) {
					await log.debug('lesson.create.video-linked', {
						stage: 'start',
						lessonId: createdLesson.id,
						slug: createdLesson.fields.slug,
						videoResourceId,
					})
					await txContext.insert(contentResourceResource).values({
						resourceOfId: createdLesson.id,
						resourceId: videoResourceId,
						position: 0,
					})
					await log.info('lesson.create.video-linked', {
						stage: 'complete',
						lessonId: createdLesson.id,
						slug: createdLesson.fields.slug,
						videoResourceId,
					})
				}

				return createdLesson
			}

			const lesson = options?.tx
				? await createLessonInContext(options.tx)
				: await db.transaction(createLessonInContext)

			// Step 4: Index the lesson in Typesense (outside transaction since it's a separate system)
			if (!options?.deferSideEffects) {
				await executeLessonCreationSideEffects(lesson)
			}

			return lesson
		} catch (error) {
			await log.error('lesson.create', {
				stage: 'flow.error',
				lessonId: newLessonId,
				slug: lessonSlug,
				videoResourceId,
				error: getErrorMessage(error),
				stack: getErrorStack(error),
			})
			throw new Error(
				'Failed to create lesson: ' +
					(error instanceof Error ? error.message : String(error)),
			)
		}
	} catch (error) {
		await log.error('lesson.parse.error', {
			slug: input.title ? slugify(input.title) : undefined,
			videoResourceId: input.videoResourceId,
			error:
				error instanceof z.ZodError
					? formatZodError(error)
					: getErrorMessage(error),
			stack: getErrorStack(error),
			source: 'writeNewLessonToDatabase.input',
		})
		if (error instanceof z.ZodError) {
			throw new Error('Invalid input for lesson creation: ' + error.message)
		}
		throw error
	}
}

// Helper function that accepts transaction context
async function createCoreLesson({
	newLessonId,
	title,
	lessonGuid,
	lessonType,
	createdById,
	tx,
}: {
	newLessonId: string
	title: string
	lessonGuid: string
	lessonType: string
	createdById: string
	tx?: DbExecutor // Transaction context
}): Promise<Lesson> {
	const lessonSlug = `${slugify(title)}~${lessonGuid}`

	try {
		await log.debug('lesson.create', {
			stage: 'core.insert.start',
			lessonId: newLessonId,
			slug: lessonSlug,
			lessonType,
			createdById,
		})

		const dbContext = tx || db // Use transaction context if provided, otherwise use db

		await dbContext.insert(contentResource).values({
			id: newLessonId,
			type: 'lesson',
			createdById,
			fields: {
				title,
				state: 'draft',
				visibility: 'unlisted',
				slug: lessonSlug,
				lessonType,
			},
		})
		await log.info('lesson.create', {
			stage: 'core.inserted',
			lessonId: newLessonId,
			slug: lessonSlug,
			createdById,
		})

		// Direct query by ID without filters
		const lesson = await dbContext.query.contentResource.findFirst({
			where: eq(contentResource.id, newLessonId),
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
		await log.debug('lesson.create', {
			stage: 'core.retrieved',
			lessonId: lesson?.id ?? newLessonId,
			slug: lesson?.fields?.slug ?? lessonSlug,
		})

		if (!lesson) {
			await log.error('lesson.create', {
				stage: 'core.notfound',
				lessonId: newLessonId,
				slug: lessonSlug,
				error: 'Lesson not found after creation',
			})
			throw new Error('Lesson not found after creation')
		}

		const lessonParsed = LessonSchema.safeParse(lesson)
		if (!lessonParsed.success) {
			await log.error('lesson.parse.error', {
				lessonId: newLessonId,
				slug: (lesson.fields as Record<string, any> | null)?.slug,
				error: formatZodError(lessonParsed.error),
				source: 'createCoreLesson',
			})
			throw new Error('Invalid lesson data')
		}

		return lessonParsed.data
	} catch (error) {
		await log.error('lesson.create', {
			stage: 'core.error',
			lessonId: newLessonId,
			slug: lessonSlug,
			error: getErrorMessage(error),
			stack: getErrorStack(error),
		})
		throw new Error(
			'Failed to create core lesson: ' +
				(error instanceof Error ? error.message : String(error)),
		)
	}
}

export async function deleteLessonFromDatabase(id: string) {
	await log.info('lesson.delete.started', { lessonId: id })

	try {
		const rawLesson = await db.query.contentResource.findFirst({
			where: and(
				eq(contentResource.id, id),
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

		const lesson = LessonSchema.nullish().safeParse(rawLesson)

		if (!lesson.success || !lesson.data) {
			await log.error('lesson.delete.notfound', {
				lessonId: id,
				parseError: lesson.success ? undefined : lesson.error.format(),
			})
			throw new Error(`Lesson with id ${id} not found or invalid.`)
		}

		await log.info('lesson.delete.resources.started', {
			lessonId: id,
			resourceCount: lesson.data.resources?.length,
		})

		// Delete lesson resources
		await db
			.delete(contentResourceResource)
			.where(eq(contentResourceResource.resourceOfId, id))

		// Delete the lesson itself
		await log.info('lesson.delete.content.started', { lessonId: id })
		await db.delete(contentResource).where(eq(contentResource.id, id))

		await log.info('lesson.delete.completed', { lessonId: id })
		return true
	} catch (error) {
		await log.error('lesson.delete.failed', {
			lessonId: id,
			error: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
		})
		throw error
	}
}
