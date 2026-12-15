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
		fields: [SEARCH_BODY_FIELD],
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
	mocks.import.mockResolvedValue([{ success: true }])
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
					search_body: 'public prose',
				},
			],
			{ action: 'upsert' },
		)
	})

	it('can restore searchable text without recreating a deleted document or a stored description', async () => {
		await backfillSearchBodies({
			client,
			collection: 'fixture-collection',
			mode: 'repair',
		})
		expect(mocks.import).toHaveBeenCalledWith(
			[{ id: lesson.id, search_body: 'syntheticword' }],
			{ action: 'update' },
		)
		expect(mocks.delete).not.toHaveBeenCalled()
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
