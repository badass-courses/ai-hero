import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import {
	contentResource as resource,
	contentResourceResource as relation,
	products,
} from '@/db/schema'
import { searchContentTypes } from '@/lib/typesense-content-filter'
import { action, cartridge, ReadError } from './composition'
import { id, limit } from './inputs'
import { question } from './survey-choices'

const page = { limit, offset: z.int().min(0).max(10000).default(0) }
const lookup = z.strictObject({ slugOrId: id.optional(), ...page })
const search = z.strictObject({
	q: z.string().trim().min(1).max(120),
	type: z.enum(searchContentTypes).optional(),
	...page,
})
// Media capability URLs can also be pasted into an editorial body.
const text = z
	.string()
	.transform((value) =>
		value.replace(
			/https?:\/\/[^\s"'<>)]*(?:[?&](?:token|signature|x-amz-signature|x-goog-signature|sig)=|stream\.mux\.com\/)[^\s"'<>)]*/gi,
			'[private media]',
		),
	)
	.nullish()
const metadata = z.object({
	slug: text,
	title: text,
	state: text,
	visibility: text,
	summary: text,
})
const editorial = metadata.extend({
	body: text,
	description: text,
	postType: text,
})
const columns = { id: true, type: true, fields: true } as const
const tier = 'privileged-content-read'

// Only named editorial fields leave this boundary. Relations such as video,
// upload, contributors and support records are never serialized.
async function resources(
	types: readonly string[],
	{ slugOrId, limit, offset }: z.output<typeof lookup>,
	q?: string,
) {
	const slug = sql`JSON_UNQUOTE(JSON_EXTRACT(${resource.fields}, '$.slug'))`
	const options = {
		columns,
		where: and(
			isNull(resource.deletedAt),
			inArray(resource.type, [...types]),
			slugOrId ? or(eq(resource.id, slugOrId), eq(slug, slugOrId)) : undefined,
			q
				? or(
						sql`LOCATE(${q}, ${slug}) > 0`,
						sql`LOCATE(${q}, JSON_UNQUOTE(JSON_EXTRACT(${resource.fields}, '$.title'))) > 0`,
					)
				: undefined,
		),
		limit: slugOrId ? 1 : limit,
		offset: slugOrId ? 0 : offset,
		orderBy: [desc(resource.updatedAt), asc(resource.id)],
	}
	if (!slugOrId) {
		const rows = await db.query.contentResource.findMany(options)
		return rows.map(({ id, type, fields }) => ({
			id,
			type,
			...metadata.parse(fields ?? {}),
		}))
	}
	const rows = await db.query.contentResource.findMany({
		...options,
		with: {
			resources: {
				columns: { position: true },
				where: isNull(relation.deletedAt),
				orderBy: asc(relation.position),
				with: { resource: { columns: { ...columns, deletedAt: true } } },
			},
		},
	})
	if (!rows.length) throw new ReadError('not_found')
	return rows.map((row) => ({
		id: row.id,
		type: row.type,
		...editorial.parse(row.fields ?? {}),
		items: row.resources
			.filter(
				({ resource: r }) =>
					!r.deletedAt &&
					(row.type === 'survey'
						? r.type === 'question'
						: [
								'lesson',
								'exercise',
								'section',
								'workshop',
								'solution',
							].includes(r.type)),
			)
			.map(({ resource: r }) => ({
				id: r.id,
				type: r.type,
				...(r.type === 'question' ? question : metadata).parse(r.fields),
			})),
	}))
}

const list = (...types: string[]) =>
	action(
		tier,
		'List ' +
			types.join(' and ') +
			' metadata including drafts. Pass slugOrId for editorial content and ordered items.',
		lookup,
		(input) => resources(types, input),
	)

export const cms = cartridge({
	posts: list('post'),
	lessons: list('lesson', 'exercise', 'solution'),
	workshops: list('workshop'),
	surveys: list('survey'),
	search: action(
		tier,
		'Search CMS titles and slugs including unpublished content.',
		search,
		({ q, type, ...pagination }) =>
			resources(type ? [type] : searchContentTypes, pagination, q),
	),
	products: action(
		tier,
		'List product metadata or look up a product by productId.',
		z.strictObject({ productId: id.optional(), ...page }),
		async ({ productId, limit, offset }) => {
			const rows = await db.query.products.findMany({
				columns: {
					id: true,
					name: true,
					type: true,
					status: true,
					fields: true,
				},
				where: productId ? eq(products.id, productId) : undefined,
				orderBy: asc(products.id),
				limit: productId ? 1 : limit,
				offset: productId ? 0 : offset,
			})
			if (productId && rows[0]?.id !== productId)
				throw new ReadError('not_found')
			return rows.map(({ id, name, type, status, fields }) => ({
				id,
				name,
				type,
				status,
				slug: metadata.parse(fields ?? {}).slug,
			}))
		},
	),
})
