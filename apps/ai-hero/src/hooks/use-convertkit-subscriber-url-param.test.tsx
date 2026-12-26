// @vitest-environment happy-dom
import React from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'

import { useConvertkitSubscriberUrlParam } from './use-convertkit-subscriber-url-param'

const mocks = vi.hoisted(() => ({
	query: '',
	replace: vi.fn(),
	setSubscriberIdFromUrl: vi.fn(async () => undefined),
}))

vi.mock('next/navigation', () => ({
	usePathname: () => '/page',
	useRouter: () => ({ replace: mocks.replace }),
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
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

it("moves the reader's id from the address to the cookie", async () => {
	expect(await open('ck_subscriber_id=12&utm_source=mail')).toBe('true')
	expect(mocks.setSubscriberIdFromUrl).toHaveBeenLastCalledWith('12')
	expect(mocks.replace).toHaveBeenLastCalledWith(
		'/page?utm_source=mail',
		{ scroll: false },
	)
})

it('leaves the address alone when the page checks the id against the link', async () => {
	expect(await open('ck_subscriber_id=12&sh_kit=abc')).toBe('true')
	expect(mocks.setSubscriberIdFromUrl).toHaveBeenLastCalledWith('12')
	expect(mocks.replace).not.toHaveBeenCalled()
})
