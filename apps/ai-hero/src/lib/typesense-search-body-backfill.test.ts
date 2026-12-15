import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Client } from 'typesense'

import {
	backfillSearchBodies,
	checkLessonSearchBody,
} from './typesense-search-body-backfill'
import { SEARCH_BODY_FIELD } from './typesense-search-body-schema'

const mocks = vi.hoisted(() => ({
	rows: vi.fn(),
	search: vi.fn(),
	export: vi.fn(),
	import: vi.fn(),
	delete: vi.fn(),
	retrieve: vi.fn(),
}))
vi.mock('@/db/client', () => ({
	db: { select: () => ({ from: () => ({ where: mocks.rows }) }) },
}))

const publicState = { state: 'published', visibility: 'public' }
const lesson = {
	id: 'lesson-test',
	title: 'Fixture',
	slug: 'fixture',
	type: 'lesson',
	...publicState,
}
const client = {
	collections: () => ({
		retrieve: mocks.retrieve,
		documents: () => ({
			search: mocks.search,
			export: mocks.export,
			import: mocks.import,
			delete: mocks.delete,
		}),
	}),
} as unknown as Client // The backfill only exercises this collection/document port.

beforeEach(() => {
	vi.resetAllMocks()
	mocks.retrieve.mockResolvedValue({
		name: 'fixture-collection',
		fields: [
			SEARCH_BODY_FIELD,
			{ name: 'description', type: 'string', optional: false },
		],
	})
	mocks.rows.mockResolvedValue([
		{
			...lesson,
			postType: null,
			body: 'syntheticword',
			summary: 'Public summary',
		},
	])
	mocks.export
		.mockResolvedValueOnce(JSON.stringify(lesson))
		.mockResolvedValue('')
	mocks.import.mockImplementation(
		async (documents: Record<string, unknown>[], { action }: { action: string }) =>
			documents.map((doc) => ({
				success: action !== 'upsert' || typeof doc.description === 'string',
			})),
	)
})

describe('search body backfill', () => {
	it('does not write or require the new schema for dry-run counts', async () => {
		await expect(
			backfillSearchBodies({
				client,
				collection: 'fixture-collection',
				mode: 'dry-run',
			}),
		).resolves.toEqual({
			scanned: 1,
			delete: 0,
			rewrite: 1,
			unexpectedStoredFields: {},
		})
		expect(mocks.import).not.toHaveBeenCalled()
		expect(mocks.delete).not.toHaveBeenCalled()
		expect(mocks.retrieve).not.toHaveBeenCalled()
	})

	it('counts unexpected field names and replaces free docs without those fields', async () => {
		const free = {
			...lesson,
			type: 'post',
			description: 'public prose',
			embedding: [0.25, 0.75],
			image: 'https://example.test/post.png',
			transcript: 'synthetic old text',
		}
		mocks.rows.mockResolvedValue([
			{
				...free,
				postType: null,
				summary: 'Public summary',
				body: 'public prose',
			},
		])
		mocks.export.mockReset()
		mocks.export
			.mockResolvedValueOnce(JSON.stringify(free))
			.mockResolvedValueOnce(JSON.stringify(free))
			.mockResolvedValue('')
		await expect(
			backfillSearchBodies({
				client,
				collection: 'fixture-collection',
				mode: 'dry-run',
			}),
		).resolves.toEqual({
			scanned: 1,
			delete: 0,
			rewrite: 1,
			unexpectedStoredFields: { transcript: 1 },
		})
		await backfillSearchBodies({
			client,
			collection: 'fixture-collection',
			mode: 'cleanup',
		})
		expect(mocks.import).toHaveBeenCalledWith(
			[
				{
					...lesson,
					type: 'post',
					description: 'public prose',
					embedding: free.embedding,
					image: free.image,
					search_body: 'public prose',
				},
			],
			{ action: 'upsert' },
		)
	})

	it('keeps stored assets on gated survivors but removes stale descriptions and stray fields', async () => {
		const assets = {
			embedding: [0.25, 0.75],
			image: 'https://example.test/lesson.png',
		}
		const stored = {
			...lesson,
			...assets,
			description: 'old gated text',
			stray: 'old fixture',
		}
		mocks.export.mockReset()
		mocks.export
			.mockResolvedValueOnce(JSON.stringify(stored))
			.mockResolvedValueOnce(JSON.stringify(stored))
			.mockResolvedValue('')
		await expect(
			backfillSearchBodies({
				client,
				collection: 'fixture-collection',
				mode: 'dry-run',
			}),
		).resolves.toEqual({
			scanned: 1,
			delete: 0,
			rewrite: 1,
			unexpectedStoredFields: { description: 1, stray: 1 },
		})
		await backfillSearchBodies({
			client,
			collection: 'fixture-collection',
			mode: 'cleanup',
		})
		expect(mocks.import).toHaveBeenCalledWith(
			[
				{
					...lesson,
					...assets,
					summary: 'Public summary',
					mux_playback_id: null,
					description: '',
					search_body: 'syntheticword',
				},
			],
			{ action: 'upsert' },
		)
	})

	it('repairs searchable text and blanks the gated description without recreating deleted documents', async () => {
		await backfillSearchBodies({
			client,
			collection: 'fixture-collection',
			mode: 'repair',
		})
		expect(mocks.import).toHaveBeenCalledWith(
			[{ id: lesson.id, search_body: 'syntheticword', description: '' }],
			{ action: 'update' },
		)
		expect(mocks.delete).not.toHaveBeenCalled()
	})

	it('does not report a blank gated description as unexpected', async () => {
		mocks.export.mockResolvedValueOnce(JSON.stringify({ ...lesson, description: '' }))
		await expect(
			backfillSearchBodies({ client, collection: 'fixture-collection', mode: 'dry-run' }),
		).resolves.toMatchObject({ unexpectedStoredFields: {} })
	})

	it('checks indexed lesson count and detects a missing body without requesting snippets', async () => {
		mocks.search
			.mockResolvedValueOnce({
				found: 1,
				hits: [{ document: { id: lesson.id } }],
			})
			.mockResolvedValueOnce({ found: 0 })
		await expect(
			checkLessonSearchBody(client, 'fixture-collection'),
		).resolves.toEqual({ lessons: 1, missing: true })
		expect(mocks.search).toHaveBeenLastCalledWith(
			expect.objectContaining({
				query_by: 'search_body',
				highlight_fields: 'none',
				exclude_fields: 'embedding,search_body',
				per_page: 0,
			}),
		)
	})
})
