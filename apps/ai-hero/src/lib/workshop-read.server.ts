import 'server-only'

import { db } from '@/db'
import { contentResource, contentResourceResource } from '@/db/schema'
import { WorkshopSchema } from '@/lib/workshops'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { measureIfSlow } from '@/server/perf'
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm'

/**
 * The whole workshop, two levels deep, with its products. For server code
 * only: it returns every stored field, so a page passes on just what it shows.
 */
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
