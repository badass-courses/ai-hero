'use server'

import { revalidatePath, revalidateTag } from 'next/cache'
import { courseBuilderAdapter, db } from '@/db'
import { contentResource, contentResourceResource } from '@/db/schema'
import { requireAttachableBodyVideos } from '@/lib/body-video-authorization'
import { requireContentUpdate } from '@/lib/content-edit-guard'
import { ModuleSchema, type Module } from '@/lib/module'
import { ResourceEdgeMetadataSchema } from '@/lib/resource-edge-metadata'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { and, asc, desc, eq, inArray, like, or, sql } from 'drizzle-orm'
import z from 'zod'

import { ContentResource } from '@coursebuilder/core/schemas'
import { last } from '@coursebuilder/nodash'

function formatZodError(error: z.ZodError): string {
	return (
		error.issues
			.map((issue) => {
				const path = issue.path.length ? issue.path.join('.') : 'root'
				return `${path}: ${issue.message}`
			})
			.join('; ') || error.message
	)
}

function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function getErrorStack(error: unknown): string | undefined {
	return error instanceof Error ? error.stack : undefined
}

export async function getTutorial(moduleSlugOrId: string) {
	const { ability } = await getServerAuthSession()

	const visibility: ('public' | 'private' | 'unlisted')[] = ability.can(
		'update',
		'Content',
	)
		? ['public', 'private', 'unlisted']
		: ['public', 'unlisted']

	const tutorial = await db.query.contentResource.findFirst({
		where: and(
			or(
				eq(
					sql`JSON_EXTRACT (${contentResource.fields}, "$.slug")`,
					moduleSlugOrId,
				),
				eq(contentResource.id, moduleSlugOrId),
			),
			eq(contentResource.type, 'tutorial'),
			inArray(
				sql`JSON_EXTRACT (${contentResource.fields}, "$.visibility")`,
				visibility,
			),
		),
		with: {
			resources: {
				with: {
					resource: {
						with: {
							resources: {
								with: {
									resource: true,
								},
							},
						},
					},
				},
				orderBy: asc(contentResourceResource.position),
			},
		},
	})

	if (!tutorial) return null

	const parsedTutorial = ModuleSchema.safeParse(tutorial)
	if (!parsedTutorial.success) {
		await log.error('tutorial.parse.error', {
			tutorialId: moduleSlugOrId,
			slug: moduleSlugOrId,
			error: formatZodError(parsedTutorial.error),
			source: 'getTutorial',
		})
		return null
	}

	return parsedTutorial.data
}

export async function getAllTutorials() {
	const { ability } = await getServerAuthSession()

	const visibility: ('public' | 'private' | 'unlisted')[] = ability.can(
		'update',
		'Content',
	)
		? ['public', 'private', 'unlisted']
		: ['public']

	const tutorials: ContentResource[] = await db.query.contentResource.findMany({
		where: and(
			eq(contentResource.type, 'tutorial'),
			inArray(
				sql`JSON_EXTRACT (${contentResource.fields}, "$.visibility")`,
				visibility,
			),
		),
		with: {
			resources: {
				with: {
					resource: {
						with: {
							resources: {
								with: {
									resource: true,
								},
								orderBy: asc(contentResourceResource.position),
							},
						},
					},
				},
				orderBy: asc(contentResourceResource.position),
			},
		},
		orderBy: desc(contentResource.createdAt),
	})

	// return tutorials

	const parsedTutorial = z.array(ModuleSchema).safeParse(tutorials)
	if (!parsedTutorial.success) {
		await log.error('tutorial.parse.error', {
			error: formatZodError(parsedTutorial.error),
			source: 'getAllTutorials',
		})
		throw new Error('Error parsing tutorial')
	}

	return parsedTutorial.data
}

export const addResourceToTutorial = async ({
	resource,
	tutorialId,
}: {
	resource: ContentResource
	tutorialId: string
}) => {
	const tutorial = await db.query.contentResource.findFirst({
		where: like(contentResource.id, `%${last(tutorialId.split('-'))}%`),
		with: {
			resources: true,
		},
	})

	if (!tutorial) {
		throw new Error(`Tutorial with id ${tutorialId} not found`)
	}
	await requireContentUpdate([tutorial.id])
	await db.insert(contentResourceResource).values({
		resourceOfId: tutorial.id,
		resourceId: resource.id,
		position: tutorial.resources.length,
	})

	return db.query.contentResourceResource.findFirst({
		where: and(
			eq(contentResourceResource.resourceOfId, tutorial.id),
			eq(contentResourceResource.resourceId, resource.id),
		),
		with: {
			resource: true,
		},
	})
}

type positionInputIten = {
	currentParentResourceId: string
	parentResourceId: string
	resourceId: string
	position: number
	children?: positionInputIten[]
}

export const updateResourcePositions = async (input: positionInputIten[]) => {
	await requireContentUpdate(
		input.flatMap((item) => [
			item.currentParentResourceId,
			item.parentResourceId,
			...(item.children ?? []).flatMap((child) => [
				child.currentParentResourceId,
				child.parentResourceId,
			]),
		]),
	)
	const result = await db.transaction(async (trx) => {
		for (const {
			currentParentResourceId,
			parentResourceId,
			resourceId,
			position,
			children,
		} of input) {
			await trx
				.update(contentResourceResource)
				.set({ position, resourceOfId: parentResourceId })
				.where(
					and(
						eq(contentResourceResource.resourceOfId, currentParentResourceId),
						eq(contentResourceResource.resourceId, resourceId),
					),
				)
			for (const child of children || []) {
				await trx
					.update(contentResourceResource)
					.set({
						position: child.position,
						resourceOfId: child.parentResourceId,
					})
					.where(
						and(
							eq(
								contentResourceResource.resourceOfId,
								child.currentParentResourceId,
							),
							eq(contentResourceResource.resourceId, child.resourceId),
						),
					)
			}
		}
	})

	return result
}

export const batchUpdateResourcePositions = async (
	updates: {
		resourceId: string
		resourceOfId: string
		currentParentResourceId: string
		position: number
		metadata?: unknown
	}[],
) => {
	if (!updates.length) return
	if (
		updates.some(
			({ resourceId, resourceOfId, currentParentResourceId }) =>
				!resourceId || !resourceOfId || !currentParentResourceId,
		)
	) {
		throw new Error('Unauthorized')
	}
	// Authorize both parents and every child before any edge is written.
	await requireContentUpdate(
		updates.flatMap((update) => [
			update.currentParentResourceId,
			update.resourceOfId,
			update.resourceId,
		]),
	)
	const parsedUpdates = updates.map((update) => ({
		...update,
		metadata: ResourceEdgeMetadataSchema.parse(update.metadata),
	}))

	try {
		await log.info('tutorial.batch-update.start', {
			batchSize: updates.length,
		})

		const startTime = performance.now()

		const result = await db.transaction(async (trx) => {
			for (const update of parsedUpdates) {
				await trx
					.update(contentResourceResource)
					.set({
						position: update.position,
						resourceOfId: update.resourceOfId,
						metadata: update.metadata,
					})
					.where(
						and(
							eq(contentResourceResource.resourceId, update.resourceId),
							eq(
								contentResourceResource.resourceOfId,
								update.currentParentResourceId,
							),
						),
					)
			}
		})

		const duration = Number((performance.now() - startTime).toFixed(2))

		await log.info('tutorial.batch-update.complete', {
			batchSize: updates.length,
			duration,
		})

		return result
	} catch (error) {
		await log.error('tutorial.batch-update.error', {
			batchSize: updates.length,
			error: getErrorMessage(error),
			stack: getErrorStack(error),
		})
		throw new Error(
			`Failed to update resource positions: ${error instanceof Error ? error.message : 'Unknown error'}`,
		)
	}
}

export const updateResourcePosition = async ({
	currentParentResourceId,
	parentResourceId,
	resourceId,
	position,
	metadata,
}: {
	currentParentResourceId: string
	parentResourceId: string
	resourceId: string
	position: number
	metadata?: unknown
}) => {
	const parentIdToLookup = currentParentResourceId ?? parentResourceId
	if (!parentIdToLookup || !parentResourceId || !resourceId) {
		throw new Error('Unauthorized')
	}
	await requireContentUpdate([parentIdToLookup, parentResourceId, resourceId])
	const parsedMetadata = ResourceEdgeMetadataSchema.parse(metadata)
	const result = await db
		.update(contentResourceResource)
		.set({ position, resourceOfId: parentResourceId, metadata: parsedMetadata })
		.where(
			and(
				eq(contentResourceResource.resourceOfId, parentIdToLookup),
				eq(contentResourceResource.resourceId, resourceId),
			),
		)

	return result
}

export async function updateTutorial(input: Module) {
	const { session, ability } = await getServerAuthSession()
	const user = session?.user
	if (!user || !ability.can('update', 'Content')) {
		throw new Error('Unauthorized')
	}

	const currentTutorial = await getTutorial(input.id)

	if (!currentTutorial) {
		throw new Error(`Tutorial with id ${input.id} not found.`)
	}

	await requireAttachableBodyVideos({
		previous: currentTutorial.fields,
		changes: input.fields,
		ability,
	})

	// Slugs are intentionally NOT regenerated when the title changes — only an
	// explicit edit to the slug field changes the slug.
	const tutorialSlug = input.fields.slug ?? currentTutorial.fields.slug

	revalidateTag('tutorials', 'max')
	revalidateTag(currentTutorial.id, 'max')
	revalidatePath('/tutorials')

	return courseBuilderAdapter.updateContentResourceFields({
		id: currentTutorial.id,
		fields: {
			...currentTutorial.fields,
			...input.fields,
			slug: tutorialSlug,
		},
	})
}
