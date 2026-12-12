// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PurchaseAnchor } from './purchase-anchor'

const scroll = vi.fn()
const disconnect = vi.fn()
let resize: () => void
let host: HTMLElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
	vi.useFakeTimers()
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	vi.stubGlobal(
		'ResizeObserver',
		class {
			constructor(callback: () => void) {
				resize = callback
			}
			observe() {}
			disconnect = disconnect
		},
	)
	host = document.body.appendChild(document.createElement('div'))
	vi.clearAllMocks()
})
afterEach(() => {
	act(() => root.unmount())
	host.remove()
	window.location.hash = ''
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

function mount(hash: string, page: 'course' | 'teams') {
	window.location.hash = hash
	const target = document.createElement('div')
	target.id = hash.slice(1)
	target.scrollIntoView = scroll
	vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({
		top: 650,
	} as DOMRect)
	host.appendChild(target)
	const child = host.appendChild(document.createElement('div'))
	root = createRoot(child)
	act(() => root.render(<PurchaseAnchor page={page} />))
}

it.each([
	['#buy', 'course'],
	['#invoice', 'teams'],
	['#seats', 'teams'],
] as const)(
	'aligns %s after hydration and a layout shift, then releases control',
	(hash, page) => {
		mount(hash, page)
		expect(scroll).toHaveBeenCalledOnce()
		resize()
		expect(scroll).toHaveBeenCalledTimes(2)
		window.dispatchEvent(new Event('wheel'))
		expect(disconnect).toHaveBeenCalled()
	},
)
it('leaves unrelated links alone', () => {
	mount('#contact', 'teams')
	expect(scroll).not.toHaveBeenCalled()
})
it('stops observing after initial layout', () => {
	mount('#invoice', 'teams')
	vi.advanceTimersByTime(3001)
	expect(disconnect).toHaveBeenCalled()
})
