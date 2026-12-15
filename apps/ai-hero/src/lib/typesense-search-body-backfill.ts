import { db } from '@/db/client'
import { contentResource } from '@/db/schema'
import { and, inArray, isNull, sql } from 'drizzle-orm'
import { Errors, type Client } from 'typesense'

import { PUBLIC_SEARCH_FIELDS } from './search-query-params'
import {
	countUnexpectedStoredFields,
	parseIndexExport,
	planIndexMaintenance,
	type SourceMetadata,
} from './typesense-index-maintenance'
import {
	isPublicPublished,
	PublicMetadataDocumentSchema,
	StoredContentAssetsSchema,
} from './typesense-public-index'
import { requireSearchBodySchema } from './typesense-search-body-schema'

export async function loadIndexSourceMetadata(
	ids: readonly string[],
	includeBody: boolean,
) {
	const jsonString = (key: string) =>
		sql<
			string | null
		>`CASE WHEN JSON_TYPE(JSON_EXTRACT(${contentResource.fields}, ${`$.${key}`})) = 'STRING' THEN JSON_UNQUOTE(JSON_EXTRACT(${contentResource.fields}, ${`$.${key}`})) END`
	const sources = new Map<string, SourceMetadata>()
	for (let i = 0; i < ids.length; i += 100) {
		const rows = await db
			.select({
				id: contentResource.id,
				type: contentResource.type,
				postType: jsonString('postType'),
				state: jsonString('state'),
				visibility: jsonString('visibility'),
				title: jsonString('title'),
				slug: jsonString('slug'),
				summary: jsonString('description'),
				body: includeBody ? jsonString('body') : sql<null>`NULL`,
			})
			.from(contentResource)
			.where(
				and(
					inArray(contentResource.id, ids.slice(i, i + 100)),
					isNull(contentResource.deletedAt),
				),
			)
		for (const row of rows) sources.set(row.id, row)
	}
	return sources
}

export async function getDictionarySearchText(
	client: Client,
	collection: string,
) {
	const entries = parseIndexExport(
		await client.collections(collection).documents().export({
			filter_by:
				'type:=[dictionary,dictionary-entry] && visibility:=public && state:=published',
			include_fields: 'id,description',
		}),
	)
	return new Map(
		entries.flatMap(({ id, description }) =>
			typeof description === 'string' ? [[id, description] as const] : [],
		),
	)
}

/** A single body-only lookup on a published lesson, with no snippets or term in logs. */
export async function checkLessonSearchBody(
	client: Client,
	collection: string,
) {
	const docs = client.collections<{ id: string }>(collection).documents()
	const lessons = await docs.search({
		q: '*',
		query_by: 'title',
		filter_by: 'type:=lesson && visibility:=public && state:=published',
		per_page: 5,
		include_fields: 'id',
		highlight_fields: 'none',
	})
	const ids = (lessons.hits ?? []).map(({ document }) => document.id)
	const sources = await loadIndexSourceMetadata(ids, true)
	for (const id of ids) {
		const source = sources.get(id)
		const word = source?.body?.match(/\b[a-zA-Z]{8,}\b/)?.[0]
		if (!isPublicPublished(source) || !word || !/^[\w~:-]+$/.test(id)) continue
		const probe = await docs.search({
			...PUBLIC_SEARCH_FIELDS,
			q: word,
			query_by: 'search_body',
			filter_by: `id:=\`${id}\` && visibility:=public && state:=published`,
			prefix: false,
			num_typos: 0,
			drop_tokens_threshold: 0,
			per_page: 0,
			highlight_fields: 'none',
		})
		return { lessons: lessons.found, missing: probe.found === 0 }
	}
	return { lessons: lessons.found, missing: false }
}

export async function backfillSearchBodies({
	client,
	collection,
	mode,
}: {
	client: Client
	collection: string
	mode: 'dry-run' | 'cleanup' | 'repair'
}) {
	if (mode !== 'dry-run')
		collection = await requireSearchBodySchema(client, collection)
	const docs = client.collections(collection).documents()
	const includeFields = Object.keys(PublicMetadataDocumentSchema.shape)
		.filter((field) => field !== 'mux_playback_id')
		.join(',')
	// Cleanup must see stored field names, including fields outside the writer
	// schema. Nothing from the export is logged except aggregate field counts.
	const exported = parseIndexExport(
		await docs.export(
			mode === 'repair' ? { include_fields: includeFields } : {},
		),
	)
	const sources = await loadIndexSourceMetadata(
		exported.map(({ id }) => id),
		mode !== 'dry-run',
	)
	const dictionaryText =
		mode === 'dry-run'
			? new Map<string, string>()
			: await getDictionarySearchText(client, collection)
	const plan = planIndexMaintenance(exported, sources, dictionaryText)
	const deletes = plan.flatMap((entry) =>
		entry.action === 'delete' ? [entry.id] : [],
	)
	const publicDocs = plan.flatMap((entry) =>
		entry.action === 'public-description' ? [entry.document] : [],
	)
	const metadataDocs = plan.flatMap((entry) =>
		entry.action === 'metadata' ? [entry.document] : [],
	)
	if (mode === 'cleanup') {
		const storedById = new Map(exported.map((doc) => [doc.id, doc]))
		const replacements = [...metadataDocs, ...publicDocs].map((doc) => ({
			...doc,
			...StoredContentAssetsSchema.parse(storedById.get(doc.id)),
		}))
		for (const id of deletes) {
			try {
				await client.collections(collection).documents(id).delete()
			} catch (error) {
				if (!(error instanceof Errors.ObjectNotFound)) throw error
			}
		}
		// Full replacement removes stale fields from free and gated docs alike.
		await importBatches(replacements, 'upsert')
	} else if (mode === 'repair') {
		// Update existing documents only; blank stale gated descriptions in place.
		await importBatches(
			[
				...publicDocs.map(({ id, search_body }) => ({ id, search_body })),
				...metadataDocs.map(({ id, search_body }) => ({
					id,
					search_body,
					description: '',
				})),
			],
			'update',
		)
	}
	return {
		scanned: plan.length,
		delete: deletes.length,
		rewrite: publicDocs.length + metadataDocs.length,
		...(mode === 'dry-run' && {
			unexpectedStoredFields: countUnexpectedStoredFields(exported, sources),
		}),
	}

	async function importBatches(
		documents: Record<string, unknown>[],
		action: 'upsert' | 'update',
	) {
		for (let i = 0; i < documents.length; i += 100) {
			const batch = documents.slice(i, i + 100)
			try {
				const result = await docs.import(batch, { action })
				if (
					result.length !== batch.length ||
					result.some((row) => row.success !== true)
				) {
					throw new Error('Incomplete Typesense import')
				}
			} catch (error) {
				if (
					action === 'update' &&
					error instanceof Errors.ImportError &&
					Array.isArray(error.importResults) &&
					error.importResults.length === batch.length &&
					error.importResults.every(
						(row) => row.success === true || row.code === 404,
					)
				)
					continue
				// Typesense import errors may include the submitted document.
				throw new Error(
					'Search body backfill batch failed; retry from a fresh read',
				)
			}
		}
	}
}
