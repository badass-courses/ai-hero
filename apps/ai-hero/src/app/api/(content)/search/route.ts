import { NextRequest, NextResponse } from 'next/server'
import {
	buildTypesenseContentFilter,
	isSearchContentType,
	searchContentTypes,
} from '@/lib/typesense-content-filter'
import {
	KEYWORD_QUERY_PARAMS,
	PUBLIC_SEARCH_FIELDS,
} from '@/lib/search-query-params'
import { getUserAbilityForRequest } from '@/server/ability-for-request'
import { log } from '@/server/logger'
import { withSkill } from '@/server/with-skill'
// App-side wrapper: maps doc type 'skill' (doc type = fields.postType) to the
// flat post URL — the shared package has no 'skill' entry yet.
import { getResourcePath } from '@/utils/resource-paths'
import Typesense from 'typesense'

import type {
	SearchParams,
	SearchResponseHit,
} from 'typesense/lib/Typesense/Documents'

/**
 * Typesense returns these fields for vector/hybrid searches but they're
 * not in the published type definitions yet.
 */
interface VectorSearchHit<
	T extends Record<string, unknown>,
> extends SearchResponseHit<T> {
	vector_distance?: number
	hybrid_search_info?: { rank_fusion_score: number }
}

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization',
	'Cache-Control': 'no-store, max-age=0',
}

export async function OPTIONS() {
	return NextResponse.json({}, { headers: corsHeaders })
}

function buildUrl(baseUrl: string, docType: string, slug: string): string {
	return `${baseUrl}${getResourcePath(docType, slug, 'view')}`
}

/** Short, query-free class for a failed hybrid search. */
function classifyHybridFailure(error: unknown): string {
	const message = error instanceof Error ? error.message : ''
	if (/no credits|insufficient_quota/i.test(message)) {
		return 'embedding_provider_quota'
	}
	return 'hybrid_failed'
}

function isDictionaryHit(type: string) {
	return type === 'dictionary' || type === 'dictionary-entry'
}

/**
 * GET /api/search?q=<query>&type=<type>&per_page=5&semantic=true
 *
 * Search AI Hero content via Typesense. Returns an agent-friendly
 * HATEOAS JSON envelope with hits and next_actions.
 *
 * Supports two modes:
 *   - keyword (default): text search across title, summary, description
 *   - hybrid (semantic=true): keyword + vector similarity via OpenAI embeddings
 *
 * Params:
 *   q          - Search query, natural language or keywords (required)
 *   type       - Filter by content type: lesson, workshop, article, cohort, post, tutorial, event
 *   per_page   - Results per page (default 5, max 20)
 *   semantic   - Enable hybrid semantic + keyword search (default false)
 */
const searchHandler = async (request: NextRequest) => {
	const { searchParams } = new URL(request.url)
	const q = searchParams.get('q')
	const type = searchParams.get('type')
	const perPage = Math.min(Number(searchParams.get('per_page') || '5'), 20)
	const semantic = searchParams.get('semantic') === 'true'

	if (!q) {
		return NextResponse.json(
			{
				ok: false,
				command: 'search',
				error: { message: 'Missing q parameter', code: 'MISSING_QUERY' },
				fix: 'Add a ?q=<query> parameter to search for content.',
				next_actions: [
					{
						command: '/api/search?q=<query>',
						description: 'Search content',
						params: {
							query: {
								description: 'Search query (natural language or keywords)',
								required: true,
							},
						},
					},
				],
			},
			{ status: 400, headers: corsHeaders },
		)
	}

	if (type && !isSearchContentType(type)) {
		return NextResponse.json(
			{
				ok: false,
				command: `search "${q}"`,
				error: { message: 'Invalid type parameter', code: 'INVALID_TYPE' },
				fix: `Use one of: ${searchContentTypes.join(', ')}.`,
				next_actions: [],
			},
			{ status: 400, headers: corsHeaders },
		)
	}

	const host = process.env.NEXT_PUBLIC_TYPESENSE_HOST
	const apiKey = process.env.TYPESENSE_WRITE_API_KEY
	const collectionName =
		process.env.TYPESENSE_COLLECTION_NAME ||
		process.env.NEXT_PUBLIC_TYPESENSE_COLLECTION_NAME ||
		'content_production'

	if (!host || !apiKey) {
		return NextResponse.json(
			{
				ok: false,
				command: 'search',
				error: {
					message: 'Typesense not configured',
					code: 'SEARCH_UNAVAILABLE',
				},
				fix: 'Set NEXT_PUBLIC_TYPESENSE_HOST and TYPESENSE_WRITE_API_KEY environment variables.',
				next_actions: [],
			},
			{ status: 503, headers: corsHeaders },
		)
	}

	try {
		const { ability } = await getUserAbilityForRequest(request)
		const client = new Typesense.Client({
			nodes: [{ host, port: 443, protocol: 'https' }],
			apiKey,
			connectionTimeoutSeconds: 5,
		})

		const filterBy = buildTypesenseContentFilter({ ability, type })

		const keywordParameters: SearchParams = {
			q,
			query_by: KEYWORD_QUERY_PARAMS.query_by,
			...PUBLIC_SEARCH_FIELDS,
			exclude_fields: `${PUBLIC_SEARCH_FIELDS.exclude_fields},description`,
			...(filterBy && { filter_by: filterBy }),
			per_page: perPage,
		}

		const hybridParameters: SearchParams = {
			...keywordParameters,
			query_by: `embedding,${KEYWORD_QUERY_PARAMS.query_by}`,
			vector_query: 'embedding:([], alpha: 0.5)',
			prefix: 'false' as unknown as boolean,
		}

		const runSearch = (params: SearchParams) =>
			client.collections(collectionName).documents().search(params)

		let mode: 'hybrid' | 'keyword' = semantic ? 'hybrid' : 'keyword'
		let fallback: { from: 'hybrid'; reason: string } | undefined
		let results: Awaited<ReturnType<typeof runSearch>>

		if (semantic) {
			try {
				results = await runSearch(hybridParameters)
			} catch (hybridError) {
				const reason = classifyHybridFailure(hybridError)
				const httpStatus =
					(hybridError as { httpStatus?: number } | null)?.httpStatus ??
					undefined
				log.warn('search.semantic_fallback', {
					reason,
					errorName:
						hybridError instanceof Error ? hybridError.name : 'UnknownError',
					httpStatus,
				})
				// If the keyword retry also throws, the outer catch returns the 500.
				results = await runSearch(keywordParameters)
				mode = 'keyword'
				fallback = { from: 'hybrid', reason }
			}
		} else {
			results = await runSearch(keywordParameters)
		}

		const baseUrl = process.env.NEXT_PUBLIC_URL || 'https://www.aihero.dev'

		const hits = (results.hits ?? []).map((_hit) => {
			const hit = _hit as VectorSearchHit<Record<string, unknown>>
			const doc = hit.document as Record<string, unknown>
			const slug = (doc.slug as string) || ''
			const docType = (doc.type as string) || ''
			const url = buildUrl(baseUrl, docType, slug)

			return {
				id: doc.id as string,
				type: docType,
				title: doc.title as string,
				slug,
				url,
				summary: (doc.summary as string) || '',
				...(hit.vector_distance != null && {
					vector_distance: hit.vector_distance,
				}),
				...(hit.hybrid_search_info != null && {
					rank_fusion_score: hit.hybrid_search_info.rank_fusion_score,
				}),
			}
		})

		const nextActions = [
			// Suggest fetching full resource for CourseBuilder resources, or opening canonical URLs for dictionary hits
			...hits.slice(0, 3).map((h) =>
				isDictionaryHit(h.type)
					? {
							command: h.url,
							description: `Open dictionary page: ${h.title}`,
						}
					: {
							command: `/api/resources?slugOrId=${h.slug}&type=${h.type}`,
							description: `Fetch full resource: ${h.title}`,
						},
			),
			// Suggest refining the search
			{
				command: `/api/search?q=<query>&type=<type>&per_page=<n>&semantic=<bool>`,
				description: 'Refine search',
				params: {
					query: {
						value: q,
						description: 'Search query',
						required: true as const,
					},
					type: {
						description: 'Content type filter',
						enum: [...searchContentTypes],
					},
					n: { default: 5, description: 'Results per page (max 20)' },
					bool: {
						value: String(semantic),
						enum: ['true', 'false'],
						description: 'Hybrid semantic + keyword search',
					},
				},
			},
		]

		return NextResponse.json(
			{
				ok: true,
				command: `search "${q}"`,
				result: {
					query: q,
					found: results.found,
					search_time_ms: results.search_time_ms,
					mode,
					...(fallback && { fallback }),
					hits,
				},
				next_actions: nextActions,
			},
			{ headers: corsHeaders },
		)
	} catch (error) {
		return NextResponse.json(
			{
				ok: false,
				command: `search "${q}"`,
				error: {
					message: 'Search failed',
					code: 'SEARCH_ERROR',
				},
				fix:
					error instanceof Error
						? `Typesense error: ${error.message}`
						: 'Check Typesense configuration and connectivity.',
				next_actions: [
					{
						command: `/api/search?q=${encodeURIComponent(q)}`,
						description: 'Retry this search',
					},
				],
			},
			{ status: 500, headers: corsHeaders },
		)
	}
}

export const GET = withSkill(searchHandler)
