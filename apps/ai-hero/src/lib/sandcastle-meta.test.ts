import { describe, expect, it } from 'vitest'

import { sandcastleDescription, sandcastleTitle } from './sandcastle-meta'

describe('sandcastleTitle', () => {
	it('keeps the full suffix when it fits', () => {
		expect(sandcastleTitle('Run Pi on E2B')).toBe(
			'Run Pi on E2B | Sandcastle docs | AI Hero',
		)
	})

	it('drops the site name when the title would be cut off', () => {
		expect(sandcastleTitle('@ai-hero/sandcastle/sandboxes/cloudflare')).toBe(
			'@ai-hero/sandcastle/sandboxes/cloudflare | Sandcastle docs',
		)
	})
})

describe('sandcastleDescription', () => {
	it('adds a line to a description too short to be useful', () => {
		expect(
			sandcastleDescription('A run can take several iterations.', ''),
		).toBe(
			'A run can take several iterations. Sandcastle docs for running coding agents in a sandbox.',
		)
	})

	it('leaves a long enough description alone', () => {
		const long =
			'By the end of this page, Pi runs on Vercel Sandbox, through pi() and vercel().'
		expect(sandcastleDescription(long, '')).toBe(long)
	})

	it('uses the fallback when a page has no description', () => {
		expect(
			sandcastleDescription(
				'',
				'Fallback text that is long enough to stand on its own in a search result.',
			),
		).toBe(
			'Fallback text that is long enough to stand on its own in a search result.',
		)
	})
})
