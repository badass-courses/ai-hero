import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/sandcastle-docs', () => ({
	SANDCASTLE_DOCS_PATH: '/sandcastle',
}))

import { sandcastleBreadcrumbs } from './sandcastle-breadcrumbs'

describe('sandcastleBreadcrumbs', () => {
	it('runs Home > Sandcastle docs > the page', () => {
		expect(
			sandcastleBreadcrumbs({ title: 'Run', href: '/sandcastle/run' }),
		).toEqual([
			{ name: 'Home', path: '/' },
			{ name: 'Sandcastle docs', path: '/sandcastle' },
			{ name: 'Run', path: '/sandcastle/run' },
		])
	})
})
