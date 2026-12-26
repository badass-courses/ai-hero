// @vitest-environment happy-dom
import * as React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation.js', () => ({ usePathname: () => '/' }))

import { BuyMoreSeats } from '@coursebuilder/commerce-next/post-purchase/buy-more-seats'

afterEach(() => {
	vi.unstubAllGlobals()
})

it('prices and buys even one more seat for a team', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	const fetched = vi.fn(async (_url: string, _request: RequestInit) =>
		Response.json({ quantity: 1, calculatedPrice: 299, fullPrice: 299 }),
	)
	vi.stubGlobal('fetch', fetched)
	const page = document.body.appendChild(document.createElement('div'))
	const root = createRoot(page)
	await React.act(async () =>
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<BuyMoreSeats productId="product" userId="user" />
			</QueryClientProvider>,
		),
	)
	const fewer = page.querySelector<HTMLButtonElement>(
		'button[aria-label^="decrease"]',
	)!
	for (let seats = 5; seats > 1; seats--)
		await React.act(async () => fewer.click())

	const checkout = () =>
		new URL(
			page.querySelector('form')!.getAttribute('action')!,
			'https://x.test',
		).searchParams
	await vi.waitFor(async () => {
		await React.act(async () => {})
		expect(checkout().get('quantity')).toBe('1')
	})
	expect(checkout().get('bulk')).toBe('true')
	expect(JSON.parse(String(fetched.mock.lastCall![1].body))).toEqual({
		productId: 'product',
		quantity: 1,
		bulk: true,
	})
	await React.act(async () => root.unmount())
})
