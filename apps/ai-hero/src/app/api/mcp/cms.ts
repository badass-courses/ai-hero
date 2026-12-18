import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import {
	contentResource as resource,
	contentResourceResource as relation,
	products,
} from '@/db/schema'
import { searchContentTypes } from '@/lib/typesense-content-filter'
import { cartridge } from '@rat-stack/capability/compose'
import { Effect, Schema as S } from 'effect'
import { read, ReadError } from './reads'
import { id, limit } from './inputs'
import { redactedQuestion, redactMediaUrls } from './survey-choices'

const page = {
	limit,
	offset: S.Int.check(S.isBetween({ minimum: 0, maximum: 10000 })).pipe(
		S.withDecodingDefaultKey(Effect.succeed(0)),
	),
}
const lookup = S.Struct({ slugOrId: S.optionalKey(id), ...page })
const search = S.Struct({
	q: S.Trim.check(S.isBetweenLength(1, 120)),
	type: S.optionalKey(S.Literals(searchContentTypes)),
	...page,
})
// Media capability URLs can also be pasted into an editorial body.
const text = z.string().transform(redactMediaUrls).nullish()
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
const field = S.optionalKey(S.NullOr(S.String))
const card = {
	id: S.String,
	type: S.String,
	slug: field,
	title: field,
	state: field,
	visibility: field,
	summary: field,
}
const item = S.Struct({
	...card,
	question: field,
	required: S.optionalKey(S.Boolean),
	choices: S.optionalKey(
		S.NullOr(S.Array(S.Struct({ answer: S.String, label: field }))),
	),
})
const resourcesOutput = S.Array(
	S.Struct({
		...card,
		body: field,
		description: field,
		postType: field,
		items: S.optionalKey(S.Array(item)),
	}),
)

// Only named editorial fields leave this boundary. Relations such as video,
// upload, contributors and support records are never serialized.
async function resources(
	types: readonly string[],
	{ slugOrId, limit, offset }: typeof lookup.Type,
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
	if (!rows.length) throw new ReadError({ code: 'not_found' })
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
				...(r.type === 'question' ? redactedQuestion : metadata).parse(
					r.fields,
				),
			})),
	}))
}

const list = <const Name extends string>(name: Name, ...types: string[]) =>
	read(
		'cms',
		name,
		'List ' +
			types.join(' and ') +
			' metadata including drafts. Pass slugOrId for editorial content and ordered items.',
		lookup,
		resourcesOutput,
		(input) => resources(types, input),
	)

export const productRead = read(
	'cms',
	'products',
	'List product metadata or look up a product by productId.',
	S.Struct({ productId: S.optionalKey(id), ...page }),
	S.Array(
		S.Struct({
			id: S.String,
			name: S.String,
			type: S.String,
			status: S.Union([S.Finite, S.String]),
			slug: field,
		}),
	),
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
			throw new ReadError({ code: 'not_found' })
		return rows.map(({ id, name, type, status, fields }) => ({
			id,
			name: redactMediaUrls(name),
			type,
			status,
			...metadata.pick({ slug: true }).parse(fields ?? {}),
		}))
	},
)
export const cms = cartridge([
	productRead,
	list('posts', 'post'),
	list('lessons', 'lesson', 'exercise', 'solution'),
	list('workshops', 'workshop'),
	list('surveys', 'survey'),
	read(
		'cms',
		'search',
		'Search CMS titles and slugs including unpublished content.',
		search,
		resourcesOutput,
		({ q, type, ...pagination }) =>
			resources(type ? [type] : searchContentTypes, pagination, q),
	),
] as const)
