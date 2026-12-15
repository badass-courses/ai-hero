import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SEARCH_BODY_FIELD } from './typesense-search-body-schema'
import type { ContentResource } from '@coursebuilder/core/schemas'

const mocks = vi.hoisted(() => ({
	create: vi.fn(),
	delete: vi.fn(),
	importDocs: vi.fn(),
	exportDocs: vi.fn(),
	collections: vi.fn(),
	retrieve: vi.fn(),
	retrieveDoc: vi.fn(),
	search: vi.fn(),
	findProgress: vi.fn(),
	getServerAuthSession: vi.fn(),
	loadGraph: vi.fn(),
	ObjectNotFound: class extends Error {},
	getPostTags: vi.fn(),
	getVideoFacts: vi.fn(),
	log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/db', () => ({
	db: { query: { resourceProgress: { findMany: mocks.findProgress } } },
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.getServerAuthSession }))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('next/cache', () => ({
	revalidateTag: vi.fn(),
	unstable_cache: (fn: unknown) => fn,
}))
vi.mock('./posts-query', () => ({ getPostTags: mocks.getPostTags }))
vi.mock('./solutions-query', () => ({ getLessonForSolution: vi.fn() }))
vi.mock('./workshops-query', () => ({
	getWorkshopsForLesson: vi.fn(async () => []),
}))
vi.mock('./video-resource-read', () => ({ getVideoResource: vi.fn() }))
vi.mock('./video-facts-query', () => ({
	getVideoFactsForResource: mocks.getVideoFacts,
	loadVideoGraph: mocks.loadGraph,
}))
vi.mock('typesense', () => ({
	default: {
		Errors: { ObjectNotFound: mocks.ObjectNotFound },
		Client: class {
			multiSearch = { perform: mocks.search }

			collections(name: string) {
				mocks.collections(name)
				return {
					retrieve: mocks.retrieve,
					documents: (id?: string) => ({
						export: mocks.exportDocs,
						create: mocks.create,
						delete: () => mocks.delete(id),
						retrieve: () => mocks.retrieveDoc(id),
						import: mocks.importDocs,
					}),
				}
			}
		},
	},
}))

import { typesenseNeighborInput } from './typesense-neighbor-input'
import {
	getNearestNeighbour,
	getPublicNearestNeighbour,
	indexAllContentToTypeSense,
	upsertPostToTypeSense,
} from './typesense-query'

describe('nearest-neighbor recommendation boundary', () => {
	it.each([
		{ documentIdsToSkip: ['invalid]id'] },
		{ documentIdsToSkip: Array.from({ length: 51 }, (_, i) => `post_${i}`) },
		{ documentId: 'x'.repeat(65) },
		{ numberOfNearestNeighborsToReturn: 56 },
		{ numberOfNearestNeighborsToReturn: 1.25 },
		{ distanceThreshold: -0.01 },
		{ distanceThreshold: 1.01 },
		{ distanceThreshold: Infinity },
	])('refuses invalid input in the router schema and before Typesense: %j', async (invalid) => {
		const input = { documentId: 'post_123~a-b', ...invalid }
		expect(typesenseNeighborInput.safeParse(input).success).toBe(false)
		await expect(
			getPublicNearestNeighbour(
				input.documentId,
				input.numberOfNearestNeighborsToReturn ?? 5,
				input.distanceThreshold ?? 1,
				input.documentIdsToSkip,
			),
		).rejects.toThrow()
		expect(mocks.collections).not.toHaveBeenCalled()
		expect(mocks.search).not.toHaveBeenCalled()
	})

	it('ignores malformed legacy progress IDs without dropping valid exclusions or the card', async () => {
		const card = { id: 'post_next', title: 'Next post', slug: 'next', type: 'post' }
		mocks.getServerAuthSession.mockResolvedValueOnce({
			session: { user: { id: 'fixture-user' } },
		})
		mocks.findProgress.mockResolvedValueOnce([
			{ resourceId: 'invalid]stored' },
			{ resourceId: 'post_completed' },
		])
		mocks.retrieveDoc.mockResolvedValueOnce({ embedding: [0.5] })
		mocks.search.mockResolvedValueOnce({
			results: [{ hits: [{ document: { ...card, state: 'published', visibility: 'public' } }] }],
		})

		await expect(getNearestNeighbour('post_seed', 5, 1)).resolves.toEqual(card)
		expect(mocks.search).toHaveBeenCalledWith({
			searches: [expect.objectContaining({
				filter_by: 'id:!=[post_seed,post_completed] && state:=published && visibility:=public && type:=[post,list,article]',
			})],
		}, {})
	})

	it('drops private, draft, and missing-visibility hits and returns only card fields', async () => {
		const card = {
			id: 'post_public', title: 'Next post', slug: 'next-post', type: 'post',
			image: 'https://example.test/cover.png',
		}
		const hit = {
			...card, state: 'published', visibility: 'public',
			description: 'Not part of a recommendation card',
			body: 'Not part of a recommendation card',
			mux_playback_id: 'example-playback-id',
		}
		mocks.retrieveDoc.mockResolvedValueOnce({ embedding: [0.25, 0.5] })
		mocks.search.mockResolvedValueOnce({ results: [{ hits: [
			{ document: { ...hit, id: 'post_private', visibility: 'private', popularity_30d: 99 } },
			{ document: { ...hit, id: 'post_draft', state: 'draft', popularity_30d: 98 } },
			{ document: { ...hit, id: 'post_unknown', visibility: undefined, popularity_30d: 97 } },
			{ document: hit },
		] }] })

		await expect(getPublicNearestNeighbour('post_seed', 5, 1, ['post_skip~a-b']))
			.resolves.toEqual(card)
		expect(mocks.search).toHaveBeenCalledWith({ searches: [expect.objectContaining({
			filter_by: 'id:!=[post_seed,post_skip~a-b] && state:=published && visibility:=public && type:=[post,list,article]',
		})] }, {})
	})
})

function resource(
	fields: Record<string, unknown>,
	type = 'post',
): ContentResource {
	return {
		id: 'resource-test',
		type,
		createdById: 'author-test',
		createdAt: new Date('2026-01-01'),
		updatedAt: new Date('2026-01-02'),
		fields: {
			title: 'Example',
			slug: 'example',
			visibility: 'public',
			state: 'published',
			...fields,
		},
		deletedAt: null,
		resources: [],
		organizationId: null,
		createdByOrganizationMembershipId: null,
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	vi.stubEnv('TYPESENSE_WRITE_API_KEY', 'test-write-key')
	vi.stubEnv('NEXT_PUBLIC_TYPESENSE_HOST', 'search.example.test')
	mocks.getPostTags.mockResolvedValue([])
	mocks.getVideoFacts.mockResolvedValue(null)
	mocks.create.mockResolvedValue({})
	mocks.delete.mockResolvedValue({})
	mocks.retrieveDoc.mockRejectedValue(new mocks.ObjectNotFound())
	mocks.importDocs.mockResolvedValue([])
	mocks.retrieve.mockResolvedValue({
		name: 'content_production',
		fields: [SEARCH_BODY_FIELD],
	})
	mocks.loadGraph.mockResolvedValue({ nodes: [], edges: [] })
})
afterEach(() => {
	vi.unstubAllEnvs()
})

describe('upsertPostToTypeSense', () => {
	it.each([
		{ state: 'draft' },
		{ state: undefined },
		{ visibility: 'private' },
		{ visibility: 'unlisted' },
		{ visibility: undefined },
	])(
		'deletes instead of writing a body when publication is not public and published: %j',
		async (fields) => {
			await expect(
				upsertPostToTypeSense(resource(fields), 'save'),
			).resolves.toEqual({ ok: true })
			expect(mocks.delete).toHaveBeenCalledOnce()
			expect(mocks.create).not.toHaveBeenCalled()
			expect(mocks.getPostTags).not.toHaveBeenCalled()
			expect(mocks.getVideoFacts).not.toHaveBeenCalled()
			expect(mocks.retrieve).not.toHaveBeenCalled()
		},
	)

	it('treats an already absent document as deleted', async () => {
		mocks.delete.mockRejectedValueOnce(new mocks.ObjectNotFound())
		await expect(
			upsertPostToTypeSense(resource({ state: 'draft' }), 'publish'),
		).resolves.toEqual({ ok: true })
		expect(mocks.create).not.toHaveBeenCalled()
	})

	it.each([
		'lesson',
		'solution',
		'cohort-lesson',
		'cohort-lesson-solution',
		'exercise',
		'explainer',
		'unknown-type',
	])('puts a %s body only in search_body', async (type) => {
		await expect(
			upsertPostToTypeSense(
				resource(
					{
						body: 'synthetic body',
						description: 'public summary',
						postType: 'article',
					},
					type,
				),
				'save',
			),
		).resolves.toEqual({ ok: true })
		expect(mocks.create).toHaveBeenCalledWith(
			expect.objectContaining({
				title: 'Example',
				slug: 'example',
				summary: 'public summary',
				search_body: 'synthetic body',
			}),
			{ action: 'upsert' },
		)
		expect(mocks.create.mock.calls[0]?.[0]).not.toHaveProperty('description')
	})

	it('keeps stored assets but no other old fields when replacing a lesson on save', async () => {
		const assets = {
			embedding: [0.25, 0.75],
			image: 'https://example.test/lesson.png',
		}
		mocks.retrieveDoc.mockResolvedValueOnce({
			...assets,
			description: 'old gated text',
			stray: 'old fixture',
		})
		await expect(
			upsertPostToTypeSense(
				resource({ body: 'new lesson text' }, 'lesson'),
				'save',
			),
		).resolves.toEqual({ ok: true })
		expect(mocks.retrieveDoc).toHaveBeenCalledWith('resource-test')
		expect(mocks.create).toHaveBeenCalledWith(
			expect.objectContaining({ ...assets, search_body: 'new lesson text' }),
			{ action: 'upsert' },
		)
		expect(mocks.create.mock.calls[0]?.[0]).not.toHaveProperty('description')
		expect(mocks.create.mock.calls[0]?.[0]).not.toHaveProperty('stray')
	})

	it('does not replace a lesson if reading its stored assets fails', async () => {
		mocks.retrieveDoc.mockRejectedValueOnce(new Error('unavailable'))
		await expect(
			upsertPostToTypeSense(resource({}, 'lesson'), 'save'),
		).resolves.toEqual({ ok: false, reason: 'write-failed' })
		expect(mocks.create).not.toHaveBeenCalled()
	})

	it.each(['post', 'article', 'page', 'list', 'skill'])(
		'preserves description and popularity behavior for published %s',
		async (type) => {
			await upsertPostToTypeSense(
				resource({ body: 'public prose', description: 'public summary' }, type),
				'save',
			)
			expect(mocks.create).toHaveBeenCalledWith(
				expect.objectContaining({
					description: 'public prose',
					summary: 'public summary',
					search_body: 'public prose',
				}),
				{ action: 'emplace' },
			)
			expect(mocks.create.mock.calls[0]?.[0]).not.toHaveProperty(
				'popularity_30d',
			)
			expect(mocks.retrieveDoc).not.toHaveBeenCalled()
		},
	)

	it.each([undefined, true])(
		'does not send bodies if search_body store is %s',
		async (store) => {
			mocks.retrieve.mockResolvedValueOnce({
				fields: [{ ...SEARCH_BODY_FIELD, store }],
			})
			await expect(
				upsertPostToTypeSense(
					resource({ body: 'synthetic body' }, 'lesson'),
					'save',
				),
			).resolves.toEqual({ ok: false, reason: 'write-failed' })
			expect(mocks.create).not.toHaveBeenCalled()
		},
	)

	it('still reports other invalid fields as validation errors', async () => {
		await expect(
			upsertPostToTypeSense(
				resource({ state: 'published', title: undefined }),
				'save',
			),
		).resolves.toEqual({ ok: false, reason: 'invalid-resource' })
		expect(mocks.create).not.toHaveBeenCalled()
		expect(mocks.log.error).toHaveBeenCalledWith(
			'typesense.resource.validate.error',
			expect.any(Object),
		)
	})
})

describe('indexAllContentToTypeSense', () => {
	it('sweeps only ineligible rows using the resolved collection', async () => {
		mocks.retrieve.mockResolvedValueOnce({
			name: 'concrete-collection',
			fields: [SEARCH_BODY_FIELD],
		})
		mocks.exportDocs.mockResolvedValueOnce(
			[
				{ id: 'keep', state: 'published', visibility: 'public' },
				{ id: 'private', state: 'published', visibility: 'private' },
				{ id: 'draft', state: 'draft', visibility: 'public' },
				{ id: 'missing-state', visibility: 'public' },
			]
				.map((doc) => JSON.stringify(doc))
				.join('\n'),
		)
		await indexAllContentToTypeSense([], true)
		expect(mocks.collections).toHaveBeenLastCalledWith('concrete-collection')
		expect(mocks.exportDocs).toHaveBeenCalledWith({
			include_fields: 'id,state,visibility',
		})
		expect(mocks.delete.mock.calls).toEqual([
			['private'],
			['draft'],
			['missing-state'],
		])
		expect(mocks.importDocs).not.toHaveBeenCalled()
	})

	it('deletes private lists and keeps stored assets only on bulk replacements', async () => {
		const assets = {
			embedding: [0.25, 0.75],
			image: 'https://example.test/lesson.png',
		}
		mocks.retrieveDoc.mockResolvedValueOnce({
			...assets,
			description: 'old gated text',
		})
		await indexAllContentToTypeSense([
			resource({ visibility: 'private' }, 'list'),
			resource({ body: 'synthetic lesson text' }, 'lesson'),
			resource({ body: 'public article text' }, 'article'),
		])
		expect(mocks.delete).toHaveBeenCalledOnce()
		expect(mocks.retrieveDoc.mock.calls).toEqual([['resource-test']])
		expect(mocks.importDocs).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					type: 'lesson',
					...assets,
					search_body: 'synthetic lesson text',
				}),
			],
			{ action: 'upsert' },
		)
		expect(mocks.importDocs.mock.calls[0]?.[0][0]).not.toHaveProperty(
			'description',
		)
		expect(mocks.importDocs).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					type: 'article',
					search_body: 'public article text',
					description: 'public article text',
				}),
			],
			{ action: 'emplace' },
		)
	})
})
