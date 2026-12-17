import 'server-only'

import { unstable_cache } from 'next/cache'
import { db } from '@/db'
import { contentResource } from '@/db/schema'
import { and, desc, eq, isNull } from 'drizzle-orm'

import { ListSchema } from './lists'
import { retryTransientDatabaseRead } from './transient-database-read'

const publicListFields = ListSchema.shape.fields.pick({
	title: true,
	slug: true,
	description: true,
	type: true,
})

function isPublicPublished(resource: {
	deletedAt: Date | null
	fields: { state?: unknown; visibility?: unknown } | null
}) {
	return (
		resource.deletedAt === null &&
		resource.fields?.state === 'published' &&
		resource.fields.visibility === 'public'
	)
}

async function getPublicListSummaries() {
	const lists = await db.query.contentResource.findMany({
		where: and(
			eq(contentResource.type, 'list'),
			isNull(contentResource.deletedAt),
		),
		columns: { id: true, fields: true, deletedAt: true },
		with: {
			resources: {
				columns: { deletedAt: true },
				with: { resource: { columns: { fields: true, deletedAt: true } } },
			},
		},
		orderBy: desc(contentResource.createdAt),
	})

	return lists.flatMap((list) => {
		if (!isPublicPublished(list)) return []
		const fields = publicListFields.safeParse(list.fields)
		if (!fields.success) return []

		return [
			{
				id: list.id,
				fields: fields.data,
				resourceCount: list.resources.filter(
					({ deletedAt, resource }) =>
						deletedAt === null && resource && isPublicPublished(resource),
				).length,
			},
		]
	})
}

export type PublicListSummary = Awaited<
	ReturnType<typeof getPublicListSummaries>
>[number]

export const getCachedPublicListSummaries = unstable_cache(
	() => retryTransientDatabaseRead(getPublicListSummaries),
	['public-list-summaries-v1'],
	{ revalidate: 3600, tags: ['lists', 'posts', 'lesson'] },
)
