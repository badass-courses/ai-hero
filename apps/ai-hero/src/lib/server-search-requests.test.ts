import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeSearchPort } from './learner-agent/search'
import { buildLocalPostGraph, buildPostsGraph } from './posts-graph'
import { getPublicNearestNeighbour } from './typesense-query'

// What each server search asks for, and how long it waits. A dropped filter
// shows drafts, and nothing on the page says so.
const { client, readFromTypesense } = vi.hoisted(() => {
	const search = vi.fn()
	const perform = vi.fn()
	const exportDocs = vi.fn()
	const retrieve = vi.fn()
	const client = { search, perform, exportDocs, retrieve }
	const typesense = {
		multiSearch: { perform },
		collections: () => ({
			documents: (id?: string) => ({
				search,
				export: exportDocs,
				retrieve: () => retrieve(id),
			}),
		}),
	}
	return {
		client,
		readFromTypesense: vi.fn(
			(read: (from: typeof typesense) => unknown, _options?: object) =>
				read(typesense),
		),
	}
})

vi.mock('./typesense-read', () => ({
	isTypesenseReadConfigured: () => true,
	readFromTypesense,
}))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('next/cache', () => ({
	unstable_cache: (read: unknown) => read,
	revalidateTag: vi.fn(),
}))
vi.mock('@/db', () => ({ db: {}, courseBuilderAdapter: {} }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: vi.fn() }))
vi.mock('./posts-query', () => ({ getPostTags: vi.fn() }))
vi.mock('./solution-data.server', () => ({ getLessonForSolution: vi.fn() }))
vi.mock('./workshops-query', () => ({ getWorkshopsForLesson: vi.fn() }))
vi.mock('./video-resource-read', () => ({ getVideoResource: vi.fn() }))
vi.mock('./video-facts-query', () => ({
	getVideoFactsForResource: vi.fn(),
	loadVideoGraph: vi.fn(),
}))

const PUBLISHED = 'state:=published && visibility:=public'
const GRAPH = `${PUBLISHED} && type:!=[dictionary,dictionary-entry]`
const waits = () => readFromTypesense.mock.calls.map(([, options]) => options)

beforeEach(() => {
	vi.clearAllMocks()
	client.perform.mockResolvedValue({ results: [{ hits: [] }] })
})

describe('the learner search', () => {
	it('asks for published, public content and the number the learner wants', async () => {
		client.search.mockResolvedValue({
			hits: [
				{
					document: { id: 'p1', type: 'post', slug: 'agents', title: 'Agents' },
				},
			],
		})
		const hits = await makeSearchPort({
			baseUrl: 'https://example.test',
		}).search({ text: 'agents', limit: 7 })

		expect(client.search).toHaveBeenCalledWith({
			q: 'agents',
			query_by: 'title,summary,description',
			exclude_fields: 'embedding,description',
			filter_by: PUBLISHED,
			per_page: 7,
		})
		expect(hits).toMatchObject([{ id: 'p1', title: 'Agents' }])
		expect(waits()).toEqual([undefined])
	})
})

describe('related posts', () => {
	it('gives up after two seconds on both reads', async () => {
		client.retrieve.mockResolvedValue({ embedding: [0.5] })
		await getPublicNearestNeighbour('post_a', 5, 1)
		expect(client.perform.mock.calls[0]?.[0].searches[0].filter_by).toContain(
			PUBLISHED,
		)
		expect(waits()).toEqual([
			{ connectionTimeoutSeconds: 2 },
			{ connectionTimeoutSeconds: 2 },
		])
	})
})

describe('the post graphs', () => {
	const searches = (call: number) =>
		client.perform.mock.calls[call]?.[0].searches

	it('export and compare only published, public content', async () => {
		client.exportDocs.mockResolvedValue(
			['a', 'b']
				.map((id, i) => JSON.stringify({ id, title: id, embedding: [i, 1] }))
				.join('\n'),
		)
		client.perform.mockResolvedValue({
			results: [{ hits: [{ document: { id: 'b' }, vector_distance: 0.25 }] }],
		})

		const graph = await buildPostsGraph()
		expect(client.exportDocs).toHaveBeenCalledWith({ filter_by: GRAPH })
		expect(searches(0)).toMatchObject([
			{
				vector_query: expect.stringContaining('[0, 1]'),
				filter_by: `${GRAPH} && id:!=a`,
			},
			{
				vector_query: expect.stringContaining('[1, 1]'),
				filter_by: `${GRAPH} && id:!=b`,
			},
		])
		expect(graph.edges).toEqual([{ source: 'a', target: 'b', weight: 0.75 }])
		expect(waits()).toEqual([
			{ connectionTimeoutSeconds: 10 },
			{ connectionTimeoutSeconds: 10 },
		])
	})

	it('look up each neighbour of one post by its own vector', async () => {
		client.retrieve.mockResolvedValue({ id: 'a', embedding: [0, 1] })
		client.perform
			.mockResolvedValueOnce({
				results: [
					{
						hits: [
							{
								document: { id: 'b', embedding: [2, 1] },
								vector_distance: 0.1,
							},
							{
								document: { id: 'c', embedding: [3, 1] },
								vector_distance: 0.2,
							},
						],
					},
				],
			})
			.mockResolvedValueOnce({
				results: [
					{ hits: [{ document: { id: 'c' }, vector_distance: 0.5 }] },
					{ hits: [] },
				],
			})

		const graph = await buildLocalPostGraph('a')
		expect(searches(0)).toMatchObject([
			{
				vector_query: expect.stringContaining('[0, 1]'),
				filter_by: `${GRAPH} && id:!=a`,
			},
		])
		expect(searches(1)).toMatchObject([
			{
				vector_query: expect.stringContaining('[2, 1]'),
				filter_by: `${GRAPH} && id:!=b`,
			},
			{
				vector_query: expect.stringContaining('[3, 1]'),
				filter_by: `${GRAPH} && id:!=c`,
			},
		])
		expect(graph.edges).toEqual([
			{ source: 'a', target: 'b', weight: 0.9 },
			{ source: 'a', target: 'c', weight: 0.8 },
			{ source: 'b', target: 'c', weight: 0.5 },
		])
	})
})
