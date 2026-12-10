import { describe, expect, it } from 'vitest'

import { searchMetadata } from './search-metadata'

describe('searchMetadata', () => {
	it('uses the post title and description when no SEO copy is set', () => {
		expect(
			searchMetadata({
				title: 'The /code-review Skill',
				description: 'Review a diff.',
			}),
		).toEqual({
			title: 'The /code-review Skill',
			description: 'Review a diff.',
		})
	})

	it('prefers seoTitle and seoDescription when set', () => {
		expect(
			searchMetadata({
				title: 'The /code-review Skill',
				description: 'Review a diff.',
				seoTitle: 'Standards and Spec Review',
				seoDescription: 'Two axes, two sub-agents.',
			}),
		).toEqual({
			title: 'Standards and Spec Review',
			description: 'Two axes, two sub-agents.',
		})
	})

	it('falls back when the SEO fields are blank', () => {
		expect(
			searchMetadata({
				title: 'T',
				description: 'D',
				seoTitle: '  ',
				seoDescription: '',
			}),
		).toEqual({ title: 'T', description: 'D' })
	})

	it('handles a missing description', () => {
		expect(searchMetadata({ title: 'T' }).title).toBe('T')
	})
})
