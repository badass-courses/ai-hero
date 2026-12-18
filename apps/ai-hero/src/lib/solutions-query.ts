'use server'

import { requireAttachableBodyVideos } from '@/lib/body-video-authorization'
import { revalidateTag } from 'next/cache'
import { courseBuilderAdapter, db } from '@/db'
import { contentResource, contentResourceResource } from '@/db/schema'
import { requireContentUpdate } from '@/lib/content-edit-guard'
import type { Solution } from '@/lib/solution'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { eq } from 'drizzle-orm'

import { getSolution } from './solution-data.server'
import { deletePostInTypeSense, upsertPostToTypeSense } from './typesense-query'

/**
 * Create a new solution for a lesson
 */
export async function createSolution({
	lessonId,
	title,
	body,
	slug,
	description,
}: {
	lessonId: string
	title: string
	body?: string
	slug: string
	description?: string
}) {
	const { session, ability } = await getServerAuthSession()
	const user = session?.user

	if (!user || !ability.can('create', 'Content')) {
		throw new Error('Unauthorized')
	}
	// Per record, not per type (security desk sec-050).
	await requireContentUpdate([lessonId])
	await requireAttachableBodyVideos({ changes: { body }, ability })

	try {
		// Create the solution resource with required fields
		const solution = await courseBuilderAdapter.createContentResource({
			type: 'solution',
			fields: {
				title,
				body: body || '',
				slug,
				description: description || '',
				state: 'draft',
				visibility: 'unlisted',
			},
			createdById: user.id,
		} as any)

		// Create the link between lesson and solution
		await db.insert(contentResourceResource).values({
			resourceId: solution.id,
			resourceOfId: lessonId,
			position: 0,
		})

		log.info('solution.created', {
			solutionId: solution.id,
			lessonId,
			userId: user.id,
		})

		try {
			await upsertPostToTypeSense(solution, 'save')
			await log.info('solution.typesense.indexed', {
				solutionId: solution.id,
				action: 'save',
			})
		} catch (error) {
			await log.error('solution.typesense.index.failed', {
				error: error instanceof Error ? error.message : String(error),
				stack: error instanceof Error ? error.stack : undefined,
				solutionId: solution.id,
			})
		}

		revalidateTag('solution', 'max')
		revalidateTag('workshop-navigation', 'max')
		return solution
	} catch (error) {
		log.error('solution.create.error', {
			error,
			lessonId,
			userId: user.id,
		})
		throw error
	}
}

/**
 * Update an existing solution
 */
export async function updateSolution(input: Partial<Solution>) {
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
		throw new Error('Solution ID is required for updates')
	}

	const currentSolution = await getSolution(id)

	if (!currentSolution) {
		throw new Error(`Solution with id ${id} not found.`)
	}

	await requireAttachableBodyVideos({
		previous: currentSolution.fields,
		changes: input.fields,
		ability,
	})

	let solutionSlug = currentSolution.fields.slug

	// Slugs are intentionally NOT regenerated when the title changes — only an
	// explicit edit to the slug field changes the slug.
	if (input.fields?.slug && input.fields.slug !== currentSolution.fields.slug) {
		solutionSlug = input.fields.slug
	}

	try {
		const updatedResource =
			await courseBuilderAdapter.updateContentResourceFields({
				id: currentSolution.id,
				fields: {
					...currentSolution.fields,
					...input.fields,
					slug: solutionSlug,
				},
			})

		try {
			await upsertPostToTypeSense(
				{
					...currentSolution,
					fields: {
						...currentSolution.fields,
						...input.fields,
						slug: solutionSlug,
					},
				},
				'save',
			)
			await log.info('solution.update.typesense.success', {
				solutionId: currentSolution.id,
				userId: user.id,
			})
		} catch (error) {
			await log.error('solution.update.typesense.failed', {
				solutionId: currentSolution.id,
				error: error instanceof Error ? error.message : String(error),
				stack: error instanceof Error ? error.stack : undefined,
				userId: user.id,
			})
		}

		log.info('solution.updated', {
			solutionId: currentSolution.id,
			userId: user.id,
		})

		revalidateTag('solution', 'max')
		revalidateTag('workshop-navigation', 'max')
		return updatedResource
	} catch (error) {
		log.error('solution.update.error', {
			error,
			solutionId: currentSolution.id,
			userId: user.id,
		})
		throw error
	}
}

/**
 * Delete a solution (hard delete - removes entirely from database)
 */
export async function deleteSolution(solutionId: string) {
	const { session, ability } = await getServerAuthSession()
	const user = session?.user

	if (!user || !ability.can('delete', 'Content')) {
		throw new Error('Unauthorized')
	}
	// Per record, not per type (security desk sec-050).
	await requireContentUpdate([solutionId])

	try {
		// Find the resource join first to get the lesson ID for logging
		const resourceJoin = await db.query.contentResourceResource.findFirst({
			where: eq(contentResourceResource.resourceId, solutionId),
		})

		const lessonId = resourceJoin?.resourceOfId

		// Hard delete the resource join
		await db
			.delete(contentResourceResource)
			.where(eq(contentResourceResource.resourceId, solutionId))

		// Hard delete the solution
		await db.delete(contentResource).where(eq(contentResource.id, solutionId))

		try {
			await deletePostInTypeSense(solutionId)
			await log.info('solution.delete.typesense.success', { solutionId })
		} catch (error) {
			await log.error('solution.delete.typesense.failed', {
				solutionId,
				error: error instanceof Error ? error.message : String(error),
				stack: error instanceof Error ? error.stack : undefined,
			})
		}

		log.info('solution.deleted', {
			solutionId,
			lessonId,
			userId: user.id,
		})

		revalidateTag('solution', 'max')
		revalidateTag('workshop-navigation', 'max')
		return { success: true }
	} catch (error) {
		log.error('solution.delete.error', {
			error,
			solutionId,
			userId: user.id,
		})
		throw error
	}
}
