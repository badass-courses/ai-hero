import { describe, expect, it } from 'vitest'

import {
	planIndexMaintenance,
	type SourceMetadata,
} from './typesense-index-maintenance'

const publicState = { state: 'published', visibility: 'public' }

function source(
	id: string,
	fields: Partial<SourceMetadata> = {},
): SourceMetadata {
	return {
		id,
		type: 'lesson',
		postType: null,
		body: 'searchable fixture',
		title: 'Lesson',
		slug: 'lesson',
		summary: 'Public summary',
		...publicState,
		...fields,
	}
}

describe('planIndexMaintenance', () => {
	it('checks indexed and authoritative publication; orphaned rows are removed', () => {
		expect(
			planIndexMaintenance(
				[
					{ id: 'private', type: 'lesson', ...publicState },
					{ id: 'draft', type: 'list', ...publicState, state: 'draft' },
					{ id: 'missing', type: 'post', ...publicState },
				],
				new Map([
					['private', source('private', { visibility: 'private' })],
					['draft', source('draft', { type: 'list' })],
				]),
				new Map(),
			),
		).toEqual([
			{ id: 'private', action: 'delete' },
			{ id: 'draft', action: 'delete' },
			{ id: 'missing', action: 'delete' },
		])
	})

	it('replaces stale paid fields even when the stored facet mislabels the lesson', () => {
		const [entry] = planIndexMaintenance(
			[
				{
					id: 'lesson',
					type: 'post',
					...publicState,
					description: 'stale fixture',
					summary: 'old summary',
					unexpected: 'stale fixture',
					embedding: [1, 0],
					has_video: true,
					free: false,
					mux_playback_id: 'old-playback',
				},
			],
			new Map([['lesson', source('lesson')]]),
			new Map(),
		)
		expect(entry?.action).toBe('metadata')
		if (entry?.action !== 'metadata') throw new Error('Expected replacement')
		expect(entry.document).toMatchObject({
			title: 'Lesson',
			summary: 'Public summary',
			search_body: 'searchable fixture',
			has_video: true,
			free: false,
			mux_playback_id: null,
		})
		expect(entry.document.description).toBe('')
		expect(JSON.stringify(entry.document)).not.toContain('stale fixture')
		expect(entry.document).not.toHaveProperty('unexpected')
		expect(entry.document).not.toHaveProperty('embedding')
	})

	it('keeps dictionary entries and public descriptions', () => {
		const id = 'ai-coding-dictionary:example'
		const [entry] = planIndexMaintenance(
			[
				{
					id,
					type: 'dictionary-entry',
					title: 'Example',
					slug: 'example',
					description: 'Public dictionary text',
					...publicState,
				},
			],
			new Map(),
			new Map([[id, 'Public dictionary text']]),
		)
		expect(entry).toMatchObject({
			action: 'public-description',
			document: {
				description: 'Public dictionary text',
				search_body: 'Public dictionary text',
			},
		})
	})
})
