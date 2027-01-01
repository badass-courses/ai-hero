// @vitest-environment happy-dom
import * as React from 'react'
import type { ResourceNavigation } from '@/lib/content-navigation'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	ContentNavigationProvider,
	useContentNavigation,
} from './content-navigation-provider'

const Reader = () => {
	const navigation = useContentNavigation()
	return <p>{navigation === null ? 'no navigation' : navigation.id}</p>
}

const loaded = (navigation: ResourceNavigation | null) => (
	<React.Suspense fallback="loading">
		<ContentNavigationProvider
			navigationDataLoader={Promise.resolve(navigation)}
		>
			<Reader />
		</ContentNavigationProvider>
	</React.Suspense>
)

describe('useContentNavigation', () => {
	const error = vi.spyOn(console, 'error')
	let container: HTMLDivElement
	let root: Root

	const show = async (element: React.ReactNode) => {
		await React.act(async () => root.render(element))
		return container.textContent
	}

	beforeEach(() => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		error.mockReset()
		container = document.createElement('div')
		root = createRoot(container)
	})
	afterEach(async () => {
		await React.act(async () => root.unmount())
		vi.unstubAllGlobals()
	})

	it('stays quiet when there is no navigation to load, as on an unknown workshop', async () => {
		expect(await show(loaded(null))).toBe('no navigation')
		expect(error).not.toHaveBeenCalled()
	})

	it('gives the loaded navigation', async () => {
		const navigation = { id: 'workshop-1' } as ResourceNavigation
		expect(await show(loaded(navigation))).toBe('workshop-1')
		expect(error).not.toHaveBeenCalled()
	})

	it('reports a missing provider and answers null', async () => {
		expect(await show(<Reader />)).toBe('no navigation')
		expect(error).toHaveBeenCalledWith(
			'useContentNavigation must be used within ContentNavigationProvider',
		)
	})
})
