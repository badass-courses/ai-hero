'use server'

import { requireAttachableBodyVideos } from '@/lib/body-video-authorization'
import { revalidatePath, revalidateTag, unstable_cache } from 'next/cache'
import { cache } from 'react'
import { subject } from '@casl/ability'
import { courseBuilderAdapter, db } from '@/db'
import {
	contentResource,
	contentResourceProduct,
	contentResourceResource,
	products as productTable,
} from '@/db/schema'
import { getContentNavigation } from '@/lib/content-navigation-query'
import {
	isRetiredProduct,
	withoutRetiredWorkshopProducts,
} from '@/lib/retired-products'
import {
	MinimalWorkshopSchema,
	WorkshopSchema,
	type CreateWorkshopWithLessonsInput,
	type Workshop,
} from '@/lib/workshops'
import { requireContentUpdate } from '@/lib/content-edit-guard'
import type { WorkshopAccessTree } from '@/lib/workshop-access-tree'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { measureIfSlow } from '@/server/perf'
import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNull,
	or,
	sql,
} from 'drizzle-orm'
import z from 'zod'

import {
	ContentResource,
	ContentResourceSchema,
	productSchema,
} from '@coursebuilder/core/schemas'

import { upsertPostToTypeSense } from './typesense-query'

export const getCachedWorkshopNavigation = unstable_cache(
	async (slug: string) => getWorkshopNavigation(slug),
	['workshop'],
	{ revalidate: 3600, tags: ['workshop', 'workshop-navigation'] },
)

/**
 * Fetches workshop navigation data
 * Uses the generic content navigation query
 */
export async function getWorkshopNavigation(moduleSlugOrId: string) {
	return getContentNavigation(moduleSlugOrId)
}

export const getCachedWorkshopProduct = unstable_cache(
	async (workshopIdOrSlug: string) => getWorkshopProduct(workshopIdOrSlug),
	['workshop'],
	{ revalidate: 3600, tags: ['workshop'] },
)

export const getCachedAllWorkshopProducts = unstable_cache(
	async (workshopIdOrSlug: string) => getAllWorkshopProducts(workshopIdOrSlug),
	['workshop'],
	{ revalidate: 3600, tags: ['workshop'] },
)

/**
 * Gets all products associated with a workshop (both standalone and cohort products)
 * Returns products sorted by priority: standalone first, then cohort products
 */
export async function getAllWorkshopProducts(workshopIdOrSlug: string) {
	const query = sql`
WITH ProductCandidates AS (
    -- Directly associated product (standalone)
    SELECT
        p.*,
        1 as priority,
        'standalone' as productSource
    FROM ${contentResource} cr
    LEFT JOIN ${contentResourceProduct} crp ON cr.id = crp.resourceId
    LEFT JOIN ${productTable} p ON crp.productId = p.id
    WHERE
        (cr.id = ${workshopIdOrSlug} OR JSON_UNQUOTE(JSON_EXTRACT(cr.fields, '$.slug')) = ${workshopIdOrSlug})
        AND cr.type = 'workshop'
        AND p.id IS NOT NULL

    UNION ALL

    -- Product associated via a cohort
    SELECT
        p_cohort.*,
        2 as priority,
        'cohort' as productSource
    FROM ${contentResource} cr_workshop -- The workshop itself
    -- Link workshop to its parent resource (which we'll check is a cohort)
    JOIN ${contentResourceResource} crr_workshop_to_parent ON cr_workshop.id = crr_workshop_to_parent.resourceId
    -- The parent resource, ensuring it's a cohort
    JOIN ${contentResource} cr_cohort ON crr_workshop_to_parent.resourceOfId = cr_cohort.id AND cr_cohort.type = 'cohort'
    -- Link cohort to product
    LEFT JOIN ${contentResourceProduct} crp_cohort ON cr_cohort.id = crp_cohort.resourceId
    LEFT JOIN ${productTable} p_cohort ON crp_cohort.productId = p_cohort.id
    WHERE
        (cr_workshop.id = ${workshopIdOrSlug} OR JSON_UNQUOTE(JSON_EXTRACT(cr_workshop.fields, '$.slug')) = ${workshopIdOrSlug})
        AND cr_workshop.type = 'workshop' -- Ensure the initial resource is a workshop
        AND p_cohort.id IS NOT NULL
)
SELECT *
FROM ProductCandidates
ORDER BY priority ASC;`
	const results = await db.execute(query)

	const parsedProducts = z.array(productSchema).safeParse(results.rows)

	if (!parsedProducts.success) {
		void log.error('workshop.product.parse.error', {
			scope: 'all',
			workshopIdOrSlug,
			error: parsedProducts.error.message,
		})
		return []
	}

	return withoutRetiredWorkshopProducts(parsedProducts.data)
}

export async function getWorkshopProduct(workshopIdOrSlug: string) {
	// This query finds a product associated with a workshop in two ways:
	// 1. Direct association: Workshop -> Product
	// 2. Indirect via cohort: Workshop -> Cohort -> Product
	//
	// It prioritizes direct associations (priority=1) over cohort associations (priority=2)
	// and returns only the first matching product

	const query = sql`
WITH ProductCandidates AS (
    -- Directly associated product
    SELECT
        p.*,
        1 as priority
    FROM ${contentResource} cr
    LEFT JOIN ${contentResourceProduct} crp ON cr.id = crp.resourceId
    LEFT JOIN ${productTable} p ON crp.productId = p.id
    WHERE
        (cr.id = ${workshopIdOrSlug} OR JSON_UNQUOTE(JSON_EXTRACT(cr.fields, '$.slug')) = ${workshopIdOrSlug})
        AND cr.type = 'workshop'
        AND p.id IS NOT NULL

    UNION ALL

    -- Product associated via a cohort
    SELECT
        p_cohort.*,
        2 as priority
    FROM ${contentResource} cr_workshop -- The workshop itself
    -- Link workshop to its parent resource (which we'll check is a cohort)
    JOIN ${contentResourceResource} crr_workshop_to_parent ON cr_workshop.id = crr_workshop_to_parent.resourceId
    -- The parent resource, ensuring it's a cohort
    JOIN ${contentResource} cr_cohort ON crr_workshop_to_parent.resourceOfId = cr_cohort.id AND cr_cohort.type = 'cohort'
    -- Link cohort to product
    LEFT JOIN ${contentResourceProduct} crp_cohort ON cr_cohort.id = crp_cohort.resourceId
    LEFT JOIN ${productTable} p_cohort ON crp_cohort.productId = p_cohort.id
    WHERE
        (cr_workshop.id = ${workshopIdOrSlug} OR JSON_UNQUOTE(JSON_EXTRACT(cr_workshop.fields, '$.slug')) = ${workshopIdOrSlug})
        AND cr_workshop.type = 'workshop' -- Ensure the initial resource is a workshop
        AND p_cohort.id IS NOT NULL
)
SELECT *
FROM ProductCandidates
ORDER BY priority ASC;`
	const results = await db.execute(query)

	// Every candidate, not just the first: a retired product retires the
	// workshop's whole offer, including any older product on the same workshop.
	if (
		results.rows.some((row) =>
			isRetiredProduct((row as { id?: string | null }).id),
		)
	)
		return null

	const parsedProduct = productSchema.safeParse(results.rows[0])

	if (!parsedProduct.success) {
		void log.error('workshop.product.parse.error', {
			scope: 'single',
			workshopIdOrSlug,
			error: parsedProduct.error.message,
		})
		return null
	}

	return parsedProduct.data
}

const _cachedMinimalWorkshop = unstable_cache(
	async (slug: string) => getMinimalWorkshop(slug),
	['workshop'],
	{ revalidate: 3600, tags: ['workshop'] },
)

/**
 * Request-scoped on top of the cross-request cache.
 *
 * `/workshops/[module]` looks the workshop up in both `generateMetadata` and
 * the page, so an unknown slug missed `unstable_cache` twice and logged
 * `workshop.query.not-found` twice per 404. `cache` makes it one lookup per
 * request. The wrapper is module-private because this file is `'use server'`
 * and every export becomes a Server Action endpoint.
 */
const _dedupedMinimalWorkshop = cache(async (slug: string) =>
	_cachedMinimalWorkshop(slug),
)

export async function getCachedMinimalWorkshop(slug: string) {
	return _dedupedMinimalWorkshop(slug)
}

export async function getMinimalWorkshop(moduleSlugOrId: string) {
	return measureIfSlow({
		event: 'perf.workshop.minimal-fetch.slow',
		spanName: 'workshop.minimal.fetch',
		thresholdMs: 100,
		data: { moduleSlugOrId },
		operation: async () => {
			const workshop = await db.query.contentResource.findFirst({
				where: and(
					or(
						eq(
							sql`JSON_EXTRACT (${contentResource.fields}, "$.slug")`,
							moduleSlugOrId,
						),
						eq(contentResource.id, moduleSlugOrId),
					),
					eq(contentResource.type, 'workshop'),
				),
				columns: {
					id: true,
					type: true,
					fields: true,
				},
			})

			if (!workshop) {
				// An unknown slug is the visitor's 404, not our fault: warn, so
				// crawler traffic does not page the error watch.
				await log.warn('workshop.query.not-found', {
					moduleSlugOrId,
				})
				return null
			}

			return MinimalWorkshopSchema.parse(workshop)
		},
	})
}

/**
 * The newest workshop a reader can buy today.
 *
 * Public, published, and attached to an active self-paced product — newest
 * `createdAt` first. This is how "the latest release" is decided everywhere it
 * matters (the offer ladder, the `/courses` hero) rather than by a constant
 * someone has to remember to edit when the next course ships. Cohort modules
 * are unlisted and carry no self-paced product, so they never qualify.
 *
 * Tagged with `products` as well as the workshop tags: attaching a product to
 * a workshop is what makes it eligible, so that write must invalidate this.
 */
export const getCachedLatestSelfPacedWorkshop = unstable_cache(
	async () => getLatestSelfPacedWorkshop(),
	['latest-self-paced-workshop-v1'],
	{ revalidate: 3600, tags: ['workshop', 'workshops', 'products'] },
)

export async function getLatestSelfPacedWorkshop() {
	const rows = await db
		.select({
			id: contentResource.id,
			type: contentResource.type,
			fields: contentResource.fields,
		})
		.from(contentResource)
		.innerJoin(
			contentResourceProduct,
			eq(contentResourceProduct.resourceId, contentResource.id),
		)
		.innerJoin(productTable, eq(productTable.id, contentResourceProduct.productId))
		.where(
			and(
				eq(contentResource.type, 'workshop'),
				isNull(contentResource.deletedAt),
				// Detaching a product is a soft delete on the join row
				// (`removeResourceFromProduct`), so without this a workshop whose
				// product was pulled would still lead as "buyable".
				isNull(contentResourceProduct.deletedAt),
				eq(
					sql`JSON_EXTRACT (${contentResource.fields}, "$.visibility")`,
					'public',
				),
				eq(sql`JSON_EXTRACT (${contentResource.fields}, "$.state")`, 'published'),
				eq(productTable.type, 'self-paced'),
				eq(productTable.status, 1),
			),
		)
		.orderBy(desc(contentResource.createdAt))
		.limit(1)

	const row = rows[0]
	if (!row) return null

	const parsed = MinimalWorkshopSchema.safeParse(row)
	if (!parsed.success) {
		await log.error('workshop.parse.error', {
			scope: 'latest-self-paced',
			error: parsed.error.message,
		})
		return null
	}
	return parsed.data
}

export async function getWorkshop(moduleSlugOrId: string) {
	return measureIfSlow({
		event: 'perf.workshop.fetch.slow',
		spanName: 'workshop.fetch',
		thresholdMs: 150,
		data: { moduleSlugOrId },
		operation: async () => {
			const { ability } = await getServerAuthSession()

			const visibility: ('public' | 'private' | 'unlisted')[] = ability.can(
				'update',
				'Content',
			)
				? ['public', 'private', 'unlisted']
				: ['public', 'unlisted']

			const workshop = await db.query.contentResource.findFirst({
				where: and(
					or(
						eq(
							sql`JSON_EXTRACT (${contentResource.fields}, "$.slug")`,
							moduleSlugOrId,
						),
						eq(contentResource.id, moduleSlugOrId),
					),
					eq(contentResource.type, 'workshop'),
					inArray(
						sql`JSON_EXTRACT (${contentResource.fields}, "$.visibility")`,
						visibility,
					),
				),
				with: {
					resources: {
						// sections and stand-alone top level resource join
						with: {
							resource: {
								// section or resource
								with: {
									resources: {
										// lessons in section join
										with: {
											resource: true, //lesson, no need for more (videos etc)
										},
										orderBy: asc(contentResourceResource.position),
									},
								},
							},
						},
						orderBy: asc(contentResourceResource.position),
					},
					resourceProducts: {
						with: {
							product: {
								with: {
									price: true,
								},
							},
						},
					},
				},
			})

			if (!workshop) return null

			const parsedWorkshop = WorkshopSchema.safeParse(workshop)
			if (!parsedWorkshop.success) {
				void log.error('workshop.parse.error', {
					scope: 'single',
					moduleSlugOrId,
					workshopId: workshop?.id,
					error: parsedWorkshop.error.message,
				})
				return null
			}

			return parsedWorkshop.data
		},
	})
}

/** Fresh membership read for the lesson ability check. Do not cache. */
export async function getWorkshopAccessTree(
	moduleSlugOrId: string,
): Promise<WorkshopAccessTree | null> {
	return measureIfSlow({
		event: 'perf.workshop.fetch.slow',
		spanName: 'workshop.fetch',
		thresholdMs: 150,
		data: { moduleSlugOrId },
		operation: async () => {
			const { ability } = await getServerAuthSession()
			const visibility = ability.can('update', 'Content')
				? ['public', 'private', 'unlisted']
				: ['public', 'unlisted']

			const workshop = await db.query.contentResource.findFirst({
				where: and(
					or(
						eq(
							sql`JSON_EXTRACT (${contentResource.fields}, "$.slug")`,
							moduleSlugOrId,
						),
						eq(contentResource.id, moduleSlugOrId),
					),
					eq(contentResource.type, 'workshop'),
					inArray(
						sql`JSON_EXTRACT (${contentResource.fields}, "$.visibility")`,
						visibility,
					),
				),
				with: {
					resources: {
						with: {
							resource: {
								columns: { id: true, type: true },
								with: {
									resources: {
										with: { resource: { columns: { id: true, type: true } } },
										orderBy: asc(contentResourceResource.position),
									},
								},
							},
						},
						orderBy: asc(contentResourceResource.position),
					},
					resourceProducts: true,
				},
			})

			if (!workshop) return null

			// The full root row keeps the legacy validation gate (e.g. an invalid
			// title or startsAt must not make a previously rejected workshop grant
			// access). The schema does not validate the joined resource payloads.
			const parsed = WorkshopSchema.safeParse(workshop)
			if (!parsed.success) {
				void log.error('workshop.parse.error', {
					scope: 'single',
					moduleSlugOrId,
					workshopId: workshop.id,
					error: parsed.error.message,
				})
				return null
			}

			return {
				id: parsed.data.id,
				type: parsed.data.type,
				fields: { startsAt: parsed.data.fields.startsAt },
				// Keep the typed join rows intact, without Zod stripping extra columns.
				resources: workshop.resources,
				resourceProducts: workshop.resourceProducts,
			}
		},
	})
}

export async function getAllWorkshops() {
	const { ability } = await getServerAuthSession()

	const visibility: ('public' | 'private' | 'unlisted')[] = ability.can(
		'update',
		'Content',
	)
		? ['public', 'private', 'unlisted']
		: ['public']

	const workshops = await db.query.contentResource.findMany({
		where: and(
			eq(contentResource.type, 'workshop'),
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

	const parsedWorkshops = z.array(WorkshopSchema).safeParse(workshops)
	if (!parsedWorkshops.success) {
		void log.error('workshop.parse.error', {
			scope: 'all',
			error: parsedWorkshops.error.message,
		})
		throw new Error('Error parsing workshop')
	}

	return parsedWorkshops.data
}

/**
 * Request-independent workshop rows for prerendered public surfaces.
 *
 * Keep this separate from `getAllWorkshops`: that loader expands visibility for
 * editors after reading their session. A cached call to it would mix private
 * workshop rows into anonymous HTML.
 */
export const getCachedPublicWorkshops = unstable_cache(
	async () => getPublicWorkshops(),
	['public-workshops-v1'],
	{ revalidate: 3600, tags: ['workshop', 'workshops'] },
)

export async function getPublicWorkshops() {
	const workshops = await db.query.contentResource.findMany({
		where: and(
			eq(contentResource.type, 'workshop'),
			eq(
				sql`JSON_EXTRACT (${contentResource.fields}, "$.visibility")`,
				'public',
			),
		),
		with: {
			resources: {
				with: {
					resource: {
						with: {
							resources: {
								with: { resource: true },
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

	const parsedWorkshops = z.array(WorkshopSchema).safeParse(workshops)
	if (!parsedWorkshops.success) {
		void log.error('workshop.parse.error', {
			scope: 'public',
			error: parsedWorkshops.error.message,
		})
		return []
	}

	return parsedWorkshops.data
}

export const addResourceToWorkshop = async ({
	resource,
	workshopId,
}: {
	resource: ContentResource
	workshopId: string
}) => {
	await requireContentUpdate([workshopId, resource.id])
	const workshop = await db.query.contentResource.findFirst({
		where: and(
			eq(contentResource.id, workshopId),
			eq(contentResource.type, 'workshop'),
		),
		with: {
			resources: true,
		},
	})

	if (!workshop) {
		throw new Error(`Workshop with id ${workshopId} not found`)
	}
	await db.insert(contentResourceResource).values({
		resourceOfId: workshop.id,
		resourceId: resource.id,
		position: workshop.resources.length,
	})

	const resourceResource = db.query.contentResourceResource.findFirst({
		where: and(
			eq(contentResourceResource.resourceOfId, workshop.id),
			eq(contentResourceResource.resourceId, resource.id),
		),
		with: {
			resource: true,
		},
	})

	revalidateTag('workshop', 'max')

	return resourceResource
}

export const updateResourcePosition = async ({
	currentParentResourceId,
	parentResourceId,
	resourceId,
	position,
}: {
	currentParentResourceId: string
	parentResourceId: string
	resourceId: string
	position: number
}) => {
	await requireContentUpdate([currentParentResourceId, parentResourceId])
	const result = await db
		.update(contentResourceResource)
		.set({ position, resourceOfId: parentResourceId })
		.where(
			and(
				eq(contentResourceResource.resourceOfId, currentParentResourceId),
				eq(contentResourceResource.resourceId, resourceId),
			),
		)

	revalidateTag('workshop', 'max')

	return result
}

export async function updateWorkshop(input: Partial<Workshop>) {
	if (!input.id) {
		throw new Error('ID is required')
	}
	const { session, ability } = await getServerAuthSession()
	const user = session?.user
	if (!user || !ability.can('update', 'Content')) {
		throw new Error('Unauthorized')
	}

	const currentWorkshop = await getWorkshop(input.id)

	if (!currentWorkshop) {
		throw new Error(`Workshop with id ${input.id} not found.`)
	}
	// Per-record check: contributor rules are createdById-conditioned, so the
	// type-level check above passes for any workshop (sec-034).
	if (ability.cannot('update', subject('Content', currentWorkshop))) {
		throw new Error('Unauthorized')
	}

	await requireAttachableBodyVideos({
		previous: currentWorkshop.fields,
		changes: input.fields,
		ability,
	})

	let workshopSlug = currentWorkshop.fields.slug

	// Slugs are intentionally NOT regenerated when the title changes — only an
	// explicit edit to the slug field changes the slug.
	if (input.fields?.slug !== currentWorkshop.fields.slug) {
		if (!input.fields?.slug) {
			throw new Error('Slug is required')
		}
		workshopSlug = input.fields?.slug
		await log.info('workshop.update.slug.manual', {
			workshopId: input.id,
			oldSlug: currentWorkshop.fields.slug,
			newSlug: workshopSlug,
			userId: user.id,
		})
	}

	try {
		await upsertPostToTypeSense(
			{
				id: currentWorkshop.id,
				organizationId: currentWorkshop.organizationId,
				type: currentWorkshop.type,
				createdAt: currentWorkshop.createdAt,
				updatedAt: new Date(),
				deletedAt: currentWorkshop.deletedAt,
				createdById: currentWorkshop.createdById,
				resources: currentWorkshop.resources as any,
				createdByOrganizationMembershipId:
					currentWorkshop.createdByOrganizationMembershipId,
				fields: {
					...currentWorkshop.fields,
					...input.fields,
					description: input.fields.description || '',
					slug: workshopSlug,
				},
			},
			'save',
		)
		await log.info('workshop.update.typesense.success', {
			workshopId: currentWorkshop.id,
			action: 'save',
			userId: user.id,
		})
	} catch (error) {
		await log.error('workshop.update.typesense.failed', {
			workshopId: currentWorkshop.id,
			action: 'save',
			userId: user.id,
			error: error instanceof Error ? error.message : String(error),
		})
	}

	const updatedWorkshop =
		await courseBuilderAdapter.updateContentResourceFields({
			id: currentWorkshop.id,
			fields: {
				...currentWorkshop.fields,
				...input.fields,
				updatedAt: new Date(),
				slug: workshopSlug,
			},
		})

	revalidateTag('workshop', 'max')
	revalidateTag('workshops', 'max')
	revalidateTag(currentWorkshop.id, 'max')
	revalidatePath('/workshops')
	revalidatePath(`/workshops/${workshopSlug}`)
	revalidatePath(`/workshops/${workshopSlug}/for-teams`)

	return {
		...updatedWorkshop,
		resources: {},
	}
}

export async function getWorkshopsForLesson(lessonId: string) {
	// Query to find all workshops containing the lesson either directly or through a section
	const query = sql`
		WITH workshop_lesson AS (
			-- Direct lesson in workshop
			SELECT DISTINCT
				w.id,
				w.type,
				w.fields,
				w.createdAt,
				w.updatedAt,
				w.deletedAt,
				w.createdById,
				w.currentVersionId,
				w.organizationId,
				w.createdByOrganizationMembershipId,
				NULL as resources
			FROM ${contentResource} w
			JOIN ${contentResourceResource} crr ON w.id = crr.resourceOfId
			WHERE w.type = 'workshop'
				AND crr.resourceId = ${lessonId}

			UNION

			-- Lesson in section in workshop
			SELECT DISTINCT
				w.id,
				w.type,
				w.fields,
				w.createdAt,
				w.updatedAt,
				w.deletedAt,
				w.createdById,
				w.currentVersionId,
				w.organizationId,
				w.createdByOrganizationMembershipId,
				NULL as resources
			FROM ${contentResource} w
			JOIN ${contentResourceResource} crr_section ON w.id = crr_section.resourceOfId
			JOIN ${contentResource} section ON section.id = crr_section.resourceId
			JOIN ${contentResourceResource} crr_lesson ON section.id = crr_lesson.resourceOfId
			WHERE w.type = 'workshop'
				AND section.type = 'section'
				AND crr_lesson.resourceId = ${lessonId}
		)
		SELECT
			id,
			type,
			fields,
			createdAt,
			updatedAt,
			deletedAt,
			createdById,
			currentVersionId,
			organizationId,
			createdByOrganizationMembershipId,
			resources
		FROM workshop_lesson
		ORDER BY createdAt ASC;
	`

	const result = await db.execute(query)
	if (!result.rows.length) {
		return []
	}

	const parsedWorkshops = z.array(ContentResourceSchema).safeParse(result.rows)
	if (!parsedWorkshops.success) {
		await log.error('workshop.lesson.parse.error', {
			lessonId,
			error: parsedWorkshops.error.message,
		})
		return []
	}

	return parsedWorkshops.data
}
