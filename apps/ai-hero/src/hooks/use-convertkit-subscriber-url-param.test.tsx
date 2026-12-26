// @vitest-environment happy-dom
import React from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'

import { useConvertkitSubscriberUrlParam } from './use-convertkit-subscriber-url-param'

const mocks = vi.hoisted(() => ({
	query: '',
	setSubscriberIdFromUrl: vi.fn(async () => undefined),
}))

vi.mock('next/navigation', () => ({
	useSearchParams: () => new URLSearchParams(mocks.query),
}))
vi.mock('@/lib/convertkit', () => ({
	setSubscriberIdFromUrl: mocks.setSubscriberIdFromUrl,
}))

async function open(query: string) {
	mocks.query = query
	function Page() {
		return <p>{String(useConvertkitSubscriberUrlParam())}</p>
	}
	const container = document.createElement('div')
	await React.act(async () => createRoot(container).render(<Page />))
	return container.textContent
}

beforeEach(() => {
	vi.clearAllMocks()
	delete window.aihReaderId
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

it('sets the id the head script took off the address, once', async () => {
	window.aihReaderId = '12'
	expect(await open('utm_source=mail')).toBe('true')
	expect(await open('')).toBe('true')
	expect(mocks.setSubscriberIdFromUrl.mock.calls).toEqual([['12']])
})

it('sets the id a page keeps in its address', async () => {
	expect(await open('ck_subscriber_id=12&sh_kit=abc')).toBe('true')
	expect(mocks.setSubscriberIdFromUrl.mock.calls).toEqual([['12']])
})

it('has nothing to do without one', async () => {
	expect(await open('utm_source=mail')).toBe('true')
	expect(mocks.setSubscriberIdFromUrl).not.toHaveBeenCalled()
})
