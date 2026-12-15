import 'server-only'

import { skipPreviewEffect } from '@/lib/preview-effects'
import { db } from '@/db'
import { resourceProgress } from '@/db/schema'
import { getServerAuthSession } from '@/server/auth'
import { deriveResourceType } from '@/lib/typesense-resource-type'
import { log } from '@/server/logger'
import { and, desc, eq, isNotNull } from 'drizzle-orm'
import { revalidateTag, unstable_cache } from 'next/cache'
import Typesense, { type Client as TypesenseClient } from 'typesense'
import type { MultiSearchRequestSchema } from 'typesense/lib/Typesense/MultiSearch'
import { z } from 'zod'

import type { ContentResource } from '@coursebuilder/core/schemas'
import { getTypesenseCollectionName } from '@coursebuilder/utils/typesense-adapter'

const TYPESENSE_COLLECTION_NAME = getTypesenseCollectionName({
	envVar: 'NEXT_PUBLIC_TYPESENSE_COLLECTION_NAME',
	defaultValue: 'content_production',
})

import type { Post, PostAction } from './posts'
import { getPostTags } from './posts-query'
import { getLessonForSolution } from './solution-data.server'
import { TypesenseResourceSchema, type TypesenseResource } from './typesense'
import { parseIndexExport } from './typesense-index-maintenance'
import {
	canReturnDescription,
	isPublicPublished,
	StoredContentAssetsSchema,
	toPublicMetadataDocument,
} from './typesense-public-index'
import {
	typesenseNeighborId,
	typesenseNeighborInput,
} from './typesense-neighbor-input'
import { requireSearchBodySchema } from './typesense-search-body-schema'
import { selectTypesenseRecommendation } from './typesense-recommendations'
import { computeVideoFacts, type VideoFacts } from './video-facts'
import { getVideoFactsForResource, loadVideoGraph } from './video-facts-query'
import { getVideoResource } from './video-resource-read'
import { getWorkshopsForLesson } from './workshops-query'

function getErrorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error)
}

/**
 * Invalidates the semantic graph caches (global + per-post local) after a
 * Typesense write. Safe to call from background jobs: revalidateTag throws
 * outside a request/render context, so we swallow that.
 */
function revalidatePostsGraph(postId?: string) {
	try {
		revalidateTag('posts-graph', 'max')
		if (postId) revalidateTag(`posts-graph-local-${postId}`, 'max')
	} catch (err) {
		void log.debug('typesense.posts-graph.revalidate-skipped', {
			postId,
			error: getErrorMessage(err),
		})
	}
}

function readString(obj: unknown, key: string): string | undefined {
	if (!obj || typeof obj !== 'object') return undefined
	const v = (obj as Record<string, unknown>)[key]
	return typeof v === 'string' && v.length > 0 ? v : undefined
}

function readTimestamp(obj: unknown, key: string): number | undefined {
	const value = readString(obj, key)
	if (!value) return undefined
	const timestamp = Date.parse(value)
	return Number.isFinite(timestamp) ? timestamp : undefined
}

function readImageUrl(obj: unknown, key: string): string | undefined {
	if (!obj || typeof obj !== 'object') return undefined
	const v = (obj as Record<string, unknown>)[key]
	if (typeof v === 'string' && v.length > 0) return v
	if (v && typeof v === 'object' && 'url' in v) {
		const url = (v as Record<string, unknown>).url
		if (typeof url === 'string' && url.length > 0) return url
	}
	return undefined
}

async function deriveResourceImage(
	post: ContentResource,
): Promise<string | undefined> {
	const fromFields =
		readImageUrl(post.fields, 'coverImage') ||
		readImageUrl(post.fields, 'image')
	if (fromFields) return fromFields

	// A Mux still's URL carries the playback id, and Mux ids play without a
	// token. The browser searches this index with a public key, so only posts —
	// free to watch anyway — may borrow their video's still; a lesson's or
	// solution's would give a paid video away.
	if (post.type !== 'post') return undefined

	const videoResourceId =
		readString(post.fields, 'videoResourceId') ||
		(post as any)?.resources?.find(
			(r: any) => r?.resource?.type === 'videoResource',
		)?.resourceId
	if (!videoResourceId) return undefined

	try {
		const videoResource = await getVideoResource(videoResourceId)
		const playbackId =
			readString(videoResource as any, 'muxPlaybackId') ||
			readString((videoResource as any)?.fields, 'muxPlaybackId')
		if (!playbackId) return undefined
		const thumbnailTime =
			(post.fields as any)?.thumbnailTime ??
			(videoResource as any)?.fields?.thumbnailTime ??
			0
		return `https://image.mux.com/${playbackId}/thumbnail.jpg?width=720&height=405&fit_mode=smartcrop&time=${thumbnailTime}`
	} catch (err) {
		void log.warn('typesense.image.video.failed', {
			postId: post.id,
			error: getErrorMessage(err),
		})
		return undefined
	}
}

async function getIndexParentResources(resource: ContentResource) {
	let parents: Pick<ContentResource, 'id' | 'type' | 'fields'>[]
	switch (resource.type) {
		case 'lesson':
			parents = await getWorkshopsForLesson(resource.id)
			break
		case 'solution': {
			const lesson = await getLessonForSolution(resource.id)
			if (!lesson) return undefined
			parents = [lesson, ...(await getWorkshopsForLesson(lesson.id))]
			break
		}
		default:
			return undefined
	}
	return parents
		.filter((parent) => isPublicPublished(parent.fields))
		.map((parent) => ({
			id: parent.id,
			title: parent.fields?.title,
			slug: parent.fields?.slug,
			type: parent.type,
			visibility: parent.fields?.visibility,
			state: parent.fields?.state,
		}))
}

async function removeIndexedResource(
	client: TypesenseClient,
	id: string,
	collection = TYPESENSE_COLLECTION_NAME,
) {
	try {
		await client.collections(collection).documents(id).delete()
	} catch (error) {
		if (!(error instanceof Typesense.Errors.ObjectNotFound)) throw error
	}
	revalidatePostsGraph(id)
}

async function readStoredContentAssets(
	client: TypesenseClient,
	collection: string,
	id: string,
) {
	try {
		const stored = await client.collections(collection).documents(id).retrieve()
		return StoredContentAssetsSchema.parse(stored)
	} catch (error) {
		if (error instanceof Typesense.Errors.ObjectNotFound) return {}
		// A failed read must not turn into a replacement that drops stored assets.
		throw new Error('Could not preserve stored Typesense assets')
	}
}

export type TypesenseUpsertResult =
	| { ok: true }
	| {
			ok: false
			reason: 'config-missing' | 'invalid-resource' | 'write-failed' | 'preview'
	  }

export async function upsertPostToTypeSense(
	post: ContentResource,
	action: PostAction,
	/**
	 * Facts a batch caller already derived from one graph read; without them
	 * each call reads the whole graph itself.
	 */
	precomputed?: { videoFacts: VideoFacts | null },
): Promise<TypesenseUpsertResult> {
	if (skipPreviewEffect('Typesense writes'))
		return { ok: false, reason: 'preview' }
	try {
		void log.debug('typesense.upsert.init', {
			host: process.env.NEXT_PUBLIC_TYPESENSE_HOST,
			hasWriteKey: !!process.env.TYPESENSE_WRITE_API_KEY,
			collection: TYPESENSE_COLLECTION_NAME,
		})

		if (
			!process.env.TYPESENSE_WRITE_API_KEY ||
			!process.env.NEXT_PUBLIC_TYPESENSE_HOST
		) {
			void log.warn('typesense.upsert.config-missing', {
				postId: post.id,
				resourceType: post.type,
			})
			return { ok: false, reason: 'config-missing' }
		}
		const typesenseWriteClient = new Typesense.Client({
			nodes: [
				{
					host: process.env.NEXT_PUBLIC_TYPESENSE_HOST!,
					port: 443,
					protocol: 'https',
				},
			],
			apiKey: process.env.TYPESENSE_WRITE_API_KEY!,
			connectionTimeoutSeconds: 2,
		})

		if (post.deletedAt || !isPublicPublished(post.fields)) {
			await removeIndexedResource(typesenseWriteClient, post.id)
			return { ok: true }
		}

		const type = deriveResourceType(post)
		const includeBody = canReturnDescription(post.type, type)
		const collection = await requireSearchBodySchema(
			typesenseWriteClient,
			TYPESENSE_COLLECTION_NAME,
		)

		void log.debug('typesense.tags.fetch', {
			postId: post.id,
			resourceType: post.type,
		})
		const tags = !includeBody
			? []
			: await getPostTags(post.id).catch((err) => {
					void log.warn('typesense.tags.fetch.failed', {
						postId: post.id,
						error: getErrorMessage(err),
					})
					return []
				})

		const parentResources = await getIndexParentResources(post)
		void log.debug('typesense.tags.found', {
			postId: post.id,
			tagCount: tags.length,
		})

		const image = includeBody ? await deriveResourceImage(post) : undefined
		// The hourly reconcile repairs missing facts after a graph read fails.
		const videoFacts = precomputed
			? precomputed.videoFacts
			: await getVideoFactsForResource(post.id).catch((err) => {
					void log.warn('typesense.video-facts.failed', {
						postId: post.id,
						error: getErrorMessage(err),
					})
					return null
				})

		void log.debug('typesense.resource.validate', {
			postId: post.id,
			resourceType: post.type,
			action,
		})
		const resource = TypesenseResourceSchema.safeParse({
			id: post.id,
			title: post.fields?.title,
			slug: post.fields?.slug,
			description: includeBody ? post.fields?.body || '' : undefined,
			summary: post.fields?.description || '',
			image,
			type,
			visibility: post.fields?.visibility,
			state: post.fields?.state,
			created_at_timestamp: post.createdAt?.getTime() ?? Date.now(),
			published_at_timestamp: readTimestamp(post.fields, 'publishedAt'),
			updated_at_timestamp: post.updatedAt?.getTime() ?? Date.now(),
			...videoFacts,
			...(tags.length > 0 && { tags: tags.map((tag) => tag) }),
			parentResources,
		})

		if (!resource.success) {
			if (!includeBody)
				await removeIndexedResource(typesenseWriteClient, post.id)
			void log.error('typesense.resource.validate.error', {
				postId: post.id,
				resourceType: post.type,
				action,
				error: resource.error.message,
			})
			return { ok: false, reason: 'invalid-resource' }
		}

		void log.debug('typesense.upsert.prepare', {
			postId: resource.data.id,
			resourceType: resource.data.type,
			action,
		})

		try {
			const storedAssets = includeBody
				? {}
				: await readStoredContentAssets(typesenseWriteClient, collection, post.id)
			await typesenseWriteClient
				.collections(collection)
				.documents()
				.create(
					{
						...(includeBody
							? resource.data
							: toPublicMetadataDocument(resource.data)),
						...storedAssets,
						...(action === 'publish' &&
							resource.data.published_at_timestamp === undefined && {
								published_at_timestamp: post.updatedAt?.getTime() ?? Date.now(),
							}),
						updated_at_timestamp: post.updatedAt?.getTime() ?? Date.now(),
						search_body: readString(post.fields, 'body') ?? '',
					},
					// Replacement drops stale fields. Emplace would retain the old body.
					{ action: includeBody ? 'emplace' : 'upsert' },
				)
			void log.info('typesense.upsert.success', {
				postId: post.id,
				resourceType: post.type,
				action,
			})
			revalidatePostsGraph(post.id)
			return { ok: true }
		} catch {
			void log.warn('typesense.upsert.failed', {
				postId: post.id,
				resourceType: post.type,
				action,
			})
			return { ok: false, reason: 'write-failed' }
		}
	} catch (error: any) {
		// Catch any unexpected errors but don't throw
		void log.error('typesense.upsert.unexpected', {
			error: getErrorMessage(error),
			postId: post.id,
			resourceType: post.type,
			action,
		})
		return { ok: false, reason: 'write-failed' }
	}
}

export async function deletePostInTypeSense(postId: string) {
	if (skipPreviewEffect('Typesense writes')) return
	try {
		void log.debug('typesense.delete.init', {
			host: process.env.NEXT_PUBLIC_TYPESENSE_HOST,
			hasWriteKey: !!process.env.TYPESENSE_WRITE_API_KEY,
			collection: TYPESENSE_COLLECTION_NAME,
		})

		if (
			!process.env.TYPESENSE_WRITE_API_KEY ||
			!process.env.NEXT_PUBLIC_TYPESENSE_HOST
		) {
			void log.warn('typesense.delete.config-missing', {
				postId,
			})
			return
		}

		let typesenseWriteClient = new Typesense.Client({
			nodes: [
				{
					host: process.env.NEXT_PUBLIC_TYPESENSE_HOST,
					port: 443,
					protocol: 'https',
				},
			],
			apiKey: process.env.TYPESENSE_WRITE_API_KEY,
			connectionTimeoutSeconds: 2,
		})

		try {
			await typesenseWriteClient
				.collections(TYPESENSE_COLLECTION_NAME)
				.documents(postId)
				.delete()
			void log.info('typesense.delete.success', {
				postId,
			})
			revalidatePostsGraph(postId)
		} catch (err: any) {
			// Check if error is "Document not found" - that's actually fine
			if (err.message?.includes('Not Found') || err.httpStatus === 404) {
				void log.debug('typesense.delete.not-found', {
					postId,
				})
				return
			}
			void log.error('typesense.delete.failed', {
				postId,
				error: getErrorMessage(err),
				httpStatus: err.httpStatus,
			})
			throw err
		}
	} catch (error: any) {
		void log.error('typesense.delete.unexpected', {
			error: getErrorMessage(error),
			postId,
		})
		throw error
	}
}

export async function indexAllContentToTypeSense(
	resources: ContentResource[],
	// Optional pre-import sweep. A paged reindex must not wipe unrelated public docs.
	deleteFirst = false,
) {
	if (skipPreviewEffect('Typesense writes')) return
	let typesenseWriteClient = new Typesense.Client({
		nodes: [
			{
				host: process.env.NEXT_PUBLIC_TYPESENSE_HOST!,
				port: 443,
				protocol: 'https',
			},
		],
		apiKey: process.env.TYPESENSE_WRITE_API_KEY!,
		connectionTimeoutSeconds: 2,
	})

	const indexableResources = []
	for (const resource of resources) {
		if (!resource.deletedAt && isPublicPublished(resource.fields)) {
			indexableResources.push(resource)
		} else {
			await removeIndexedResource(typesenseWriteClient, resource.id)
		}
	}
	if (indexableResources.length === 0 && !deleteFirst) return
	const collection = await requireSearchBodySchema(
		typesenseWriteClient,
		TYPESENSE_COLLECTION_NAME,
	)
	if (deleteFirst) {
		// Export just the fields needed for the exact predicate, including docs
		// with missing state/visibility that a negative facet filter could miss.
		const docs = typesenseWriteClient.collections(collection).documents()
		const indexed = parseIndexExport(
			await docs.export({ include_fields: 'id,state,visibility' }),
		)
		for (const doc of indexed) {
			if (
				!isPublicPublished({ state: doc.state, visibility: doc.visibility })
			) {
				await removeIndexedResource(typesenseWriteClient, doc.id, collection)
			}
		}
	}
	if (indexableResources.length === 0) return

	// Computed once for the whole run: every resource's facts come from the
	// same graph read.
	const videoFacts: Map<string, VideoFacts> | null = await loadVideoGraph()
		.then(computeVideoFacts)
		.catch((err) => {
			void log.warn('typesense.index-all.video-facts.failed', {
				error: getErrorMessage(err),
			})
			return null
		})

	const buildDocument = async (resource: ContentResource) => {
		const type = deriveResourceType(resource)
		const includeBody = canReturnDescription(resource.type, type)
		const image = !includeBody
			? undefined
			: await deriveResourceImage(resource).catch((err) => {
					void log.warn('typesense.index-all.image.failed', {
						resourceId: resource.id,
						error: getErrorMessage(err),
					})
					return undefined
				})
		const now = Date.now()
		// Free docs are patched, preserving the existing publish sort timestamp.
		// Metadata-only docs are replaced, so take their timestamp from source.
		const parsedResource = TypesenseResourceSchema.safeParse({
			id: resource.id,
			title: resource?.fields?.title,
			slug: resource?.fields?.slug,
			description: includeBody
				? resource.fields?.body || resource.fields?.description
				: undefined,
			...(!includeBody && {
				summary: resource.fields?.description || '',
				parentResources: await getIndexParentResources(resource),
				published_at_timestamp: readTimestamp(resource.fields, 'publishedAt'),
			}),
			image,
			type,
			visibility: resource?.fields?.visibility,
			state: resource?.fields?.state,
			created_at_timestamp: resource.createdAt?.getTime() ?? now,
			updated_at_timestamp: resource.updatedAt?.getTime() ?? now,
			...videoFacts?.get(resource.id),
		})

		if (!parsedResource.success) {
			if (!includeBody)
				await removeIndexedResource(typesenseWriteClient, resource.id)
			void log.error('typesense.index-all.resource.parse.error', {
				resourceId: resource.id,
				resourceType: resource.type,
				error: parsedResource.error.message,
			})
			return null
		}

		const storedAssets = includeBody
			? {}
			: await readStoredContentAssets(typesenseWriteClient, collection, resource.id)
		return {
			includeBody,
			document: {
				...(includeBody
					? parsedResource.data
					: toPublicMetadataDocument(parsedResource.data)),
				...storedAssets,
				search_body: readString(resource.fields, 'body') ?? '',
			},
		}
	}

	const CONCURRENCY = 20
	const freeDocuments: (TypesenseResource & { search_body: string })[] = []
	const metadataDocuments: typeof freeDocuments = []
	for (let i = 0; i < indexableResources.length; i += CONCURRENCY) {
		const batch = indexableResources.slice(i, i + CONCURRENCY)
		const built = await Promise.all(batch.map(buildDocument))
		for (const doc of built) {
			if (doc)
				(doc.includeBody ? freeDocuments : metadataDocuments).push(doc.document)
		}
	}

	const documentCount = freeDocuments.length + metadataDocuments.length
	if (documentCount === 0) {
		void log.debug('typesense.index-all.empty', {
			collection: TYPESENSE_COLLECTION_NAME,
		})
		return
	}

	try {
		const docs = typesenseWriteClient.collections(collection).documents()
		if (metadataDocuments.length > 0)
			await docs.import(metadataDocuments, { action: 'upsert' })
		if (freeDocuments.length > 0)
			await docs.import(freeDocuments, { action: 'emplace' })

		void log.info('typesense.index-all.success', {
			collection: TYPESENSE_COLLECTION_NAME,
			documentCount,
		})
	} catch {
		void log.error('typesense.index-all.error', {
			collection: TYPESENSE_COLLECTION_NAME,
			documentCount,
		})
		throw new Error('Typesense bulk import failed')
	}
}

export async function getNearestNeighbour(
	documentId: string,
	numberOfNearestNeighborsToReturn: number,
	distanceThreshold: number,
	documentIdsToSkip?: string[],
) {
	let completedItemIds: string[] = []
	const { session } = await getServerAuthSession()
	if (session?.user?.id) {
		try {
			const progress = await db.query.resourceProgress.findMany({
				where: and(
					eq(resourceProgress.userId, session.user.id),
					isNotNull(resourceProgress.completedAt),
				),
				orderBy: desc(resourceProgress.completedAt),
				columns: {
					resourceId: true,
				},
			})
			completedItemIds = progress?.map((p: any) => p.resourceId) ?? []
		} catch (error) {
			void log.error('typesense.query.progress.error', {
				documentId,
				userId: session.user.id,
				error: getErrorMessage(error),
			})
		}
	}

	return queryNearestNeighbour(
		documentId,
		numberOfNearestNeighborsToReturn,
		distanceThreshold,
		completedItemIds,
		documentIdsToSkip,
	)
}

const _getCachedPublicNearestNeighbour = unstable_cache(
	async (
		documentId: string,
		numberOfNearestNeighborsToReturn: number,
		distanceThreshold: number,
		documentIdsToSkip?: string[],
	) =>
		queryNearestNeighbour(
			documentId,
			numberOfNearestNeighborsToReturn,
			distanceThreshold,
			[],
			documentIdsToSkip,
		),
	['public-nearest-neighbour-v2'],
	{ revalidate: 3600, tags: ['posts-graph'] },
)

/** Shared, request-independent recommendations for prerendered content. */
export async function getPublicNearestNeighbour(
	documentId: string,
	numberOfNearestNeighborsToReturn: number,
	distanceThreshold: number,
	documentIdsToSkip?: string[],
) {
	return _getCachedPublicNearestNeighbour(
		documentId,
		numberOfNearestNeighborsToReturn,
		distanceThreshold,
		documentIdsToSkip,
	)
}

const recommendationCard = TypesenseResourceSchema.pick({
	id: true,
	title: true,
	slug: true,
	type: true,
	image: true,
})
const recommendationHit = z.object({
	document: recommendationCard.extend({
		state: z.literal('published'),
		visibility: z.literal('public'),
		popularity_30d: TypesenseResourceSchema.shape.popularity_30d,
		updated_at_timestamp: TypesenseResourceSchema.shape.updated_at_timestamp,
	}),
	vector_distance: z.number().optional(),
})

async function queryNearestNeighbour(
	documentId: string,
	numberOfNearestNeighborsToReturn: number,
	distanceThreshold: number,
	completedItemIds: string[],
	documentIdsToSkip?: string[],
) {
	// Reject invalid caller input. A legacy progress row must not break recommendations.
	const input = typesenseNeighborInput.parse({
		documentId,
		numberOfNearestNeighborsToReturn,
		distanceThreshold,
		documentIdsToSkip,
	})
	const excludedItemIds = Array.from(
		new Set([
			input.documentId,
			...completedItemIds.filter((id) => typesenseNeighborId.safeParse(id).success),
			...(input.documentIdsToSkip ?? []),
		]),
	)

	if (
		!process.env.TYPESENSE_WRITE_API_KEY ||
		!process.env.NEXT_PUBLIC_TYPESENSE_HOST
	) {
		void log.warn('typesense.query.config-missing', {
			documentId,
		})
		return
	}
	const typesenseWriteClient = new Typesense.Client({
		nodes: [
			{
				host: process.env.NEXT_PUBLIC_TYPESENSE_HOST!,
				port: 443,
				protocol: 'https',
			},
		],
		apiKey: process.env.TYPESENSE_WRITE_API_KEY!,
		connectionTimeoutSeconds: 2,
	})
	const document: any = await typesenseWriteClient
		.collections(TYPESENSE_COLLECTION_NAME)
		.documents(documentId)
		.retrieve()

	if (!document) {
		void log.debug('typesense.query.not-found', {
			documentId,
		})
		return null
	}
	// Docs indexed while the embedder is unavailable carry no vector. Skip the
	// recommendation rather than throwing on a missing array.
	if (!Array.isArray(document.embedding) || document.embedding.length === 0) {
		void log.debug('typesense.query.no-vector', { documentId })
		return null
	}

	const searchRequests: { searches: MultiSearchRequestSchema[] } = {
		searches: [
			{
				collection: TYPESENSE_COLLECTION_NAME,
				q: '*',
				vector_query: `embedding:([${document.embedding.join(', ')}], k:${input.numberOfNearestNeighborsToReturn}, distance_threshold: ${input.distanceThreshold})`,
				include_fields: 'id,title,slug,type,image,state,visibility,popularity_30d,updated_at_timestamp',
				filter_by: `id:!=[${excludedItemIds.join(',')}] && state:=published && visibility:=public && type:=[post,list,article]`,
			},
		],
	}
	const commonSearchParams: Partial<MultiSearchRequestSchema> = {}

	try {
		const { results } = await typesenseWriteClient.multiSearch.perform(
			searchRequests,
			commonSearchParams,
		)

		const [result] = z.array(z.object({ hits: z.array(z.unknown()) })).parse(results)
		const candidates = (result?.hits ?? []).flatMap((hit) => {
			const parsed = recommendationHit.safeParse(hit)
			if (!parsed.success) return []
			return [{
				document: parsed.data.document,
				vectorDistance: parsed.data.vector_distance,
			}]
		})
		const selectedRecommendation = selectTypesenseRecommendation(candidates)

		void log.debug('typesense.query.recommendation.selected', {
			documentId,
			selectedId: selectedRecommendation?.id,
			excludedItemIds,
			candidateIds: candidates.map((hit) => hit.document.id),
			candidatePopularity: candidates.map(
				(hit) => hit.document.popularity_30d ?? 0,
			),
			candidateVectorDistances: candidates.map((hit) => hit.vectorDistance),
		})

		return selectedRecommendation
			? recommendationCard.parse(selectedRecommendation)
			: null
	} catch (e) {
		void log.error('typesense.query.error', {
			documentId,
			error: getErrorMessage(e),
		})
		return null
	}
}
