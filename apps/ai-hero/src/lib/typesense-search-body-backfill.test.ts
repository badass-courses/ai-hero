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
		).resolves.toEqual({ scanned: 1, delete: 0, rewrite: 1 })
		expect(mocks.import).not.toHaveBeenCalled()
		expect(mocks.delete).not.toHaveBeenCalled()
		expect(mocks.retrieve).not.toHaveBeenCalled()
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
