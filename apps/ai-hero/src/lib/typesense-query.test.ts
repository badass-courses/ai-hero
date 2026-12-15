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
	loadGraph: vi.fn(),
	ObjectNotFound: class extends Error {},
	getPostTags: vi.fn(),
	getVideoFacts: vi.fn(),
	log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: vi.fn() }))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('next/cache', () => ({
	revalidateTag: vi.fn(),
	unstable_cache: (fn: unknown) => fn,
}))
vi.mock('./posts-query', () => ({ getPostTags: mocks.getPostTags }))
vi.mock('./solution-data.server', () => ({ getLessonForSolution: vi.fn() }))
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

import {
	indexAllContentToTypeSense,
	upsertPostToTypeSense,
} from './typesense-query'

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
