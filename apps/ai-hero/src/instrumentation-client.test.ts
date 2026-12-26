// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { TIDY_ADDRESS_BOOTSTRAP } from '@/lib/tidy-address'

const scripts = () =>
	Array.from(document.head.querySelectorAll('script'), (s) => s.textContent)

beforeEach(() => {
	vi.resetModules()
	document.head.replaceChildren()
})
afterEach(() => {
	delete window.aihAddressTidied
})

it('tidies the address of a page that came without the head script', async () => {
	await import('./instrumentation-client')
	expect(scripts()).toEqual([TIDY_ADDRESS_BOOTSTRAP])
})

it('leaves it to the head script anywhere else', async () => {
	window.aihAddressTidied = true
	await import('./instrumentation-client')
	expect(scripts()).toEqual([])
})
