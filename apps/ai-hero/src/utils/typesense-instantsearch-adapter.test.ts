import { describe, expect, it, vi } from 'vitest'

vi.mock('typesense-instantsearch-adapter', () => ({
	default: class Adapter {},
}))

import { typsenseAdapterConfig } from './typesense-instantsearch-adapter'

describe('public search adapter', () => {
	it('queries search_body but does not request it or highlight it', () => {
		const params = typsenseAdapterConfig.additionalSearchParameters
		expect(params.query_by?.split(',')).toContain('search_body')
		expect(params.exclude_fields?.split(',')).toContain('search_body')
		expect(params.highlight_fields).toBe('title,summary,description')
		expect(params.highlight_full_fields).toBe('none')
	})
})
