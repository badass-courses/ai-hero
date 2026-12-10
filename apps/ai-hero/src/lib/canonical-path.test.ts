import { describe, expect, it } from 'vitest'

import { canonicalPathForSlug, isAliasSlug } from './canonical-path'

describe('canonicalPathForSlug', () => {
	it('keeps ordinary slugs at their own URL', () => {
		expect(canonicalPathForSlug('a-complete-guide-to-agents-md')).toBe(
			'/a-complete-guide-to-agents-md',
		)
		expect(isAliasSlug('a-complete-guide-to-agents-md')).toBe(false)
	})

	it('points the skills catalog list at /skills', () => {
		expect(canonicalPathForSlug('skills-catalog')).toBe('/skills')
		expect(isAliasSlug('skills-catalog')).toBe(true)
	})

	it('points changelog posts at the skills route that owns them', () => {
		expect(
			canonicalPathForSlug(
				'skills-changelog-v13-implement-spec-pr-retro-and-glossary-md',
			),
		).toBe(
			'/skills/skills-changelog-v13-implement-spec-pr-retro-and-glossary-md',
		)
	})

	it('does not capture skill pages that merely start with "skills-"', () => {
		expect(canonicalPathForSlug('skills-grill-me')).toBe('/skills-grill-me')
	})
})
