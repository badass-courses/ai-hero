// @vitest-environment happy-dom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { PrivateCompOffer } from './private-comp-offer'

const router = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

const request = vi.fn<Parameters<typeof fetch>, Promise<Response>>()
let root: Root

beforeEach(async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	vi.stubGlobal('fetch', request)
	root = createRoot(document.body.appendChild(document.createElement('div')))
	await act(async () =>
		root.render(
			<PrivateCompOffer
				productId="product-s00zs"
				path="/cohorts/c5-fixture"
				email="claimant@example.test"
			/>,
		),
	)
})
afterEach(async () => {
	await act(async () => root.unmount())
	document.body.innerHTML = ''
	request.mockReset()
	router.push.mockReset()
	vi.unstubAllGlobals()
})

it.each([
	[true, '/thanks/redeem?purchaseId=purchase-1'],
	[false, '/thanks/redeem?purchaseId=purchase-1&email=unsent'],
])('finishes the claim when emailSent is %s', async (emailSent, page) => {
	request.mockResolvedValueOnce(
		Response.json({ purchase: { id: 'purchase-1' }, emailSent }),
	)
	await act(async () => {
		document
			.querySelector('form')!
			.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
		await vi.waitFor(() => expect(router.push).toHaveBeenCalled())
	})
	expect(router.push).toHaveBeenCalledWith(page)
})
