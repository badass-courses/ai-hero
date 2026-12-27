// @vitest-environment happy-dom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { OUR_ADDRESS_REASON } from '@/lib/login-email'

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

async function type(value: string) {
	const input = document.querySelector('input')!
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			'value',
		)!.set!.call(input, value)
		input.dispatchEvent(new Event('input', { bubbles: true }))
	})
}

async function submit() {
	await act(async () => {
		document
			.querySelector('form')!
			.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
		await new Promise((resolve) => setTimeout(resolve, 20))
	})
}

it.each([
	[true, '/thanks/redeem?purchaseId=purchase-1'],
	[false, '/thanks/redeem?purchaseId=purchase-1&email=unsent'],
])('finishes the claim when emailSent is %s', async (emailSent, page) => {
	request.mockResolvedValueOnce(
		Response.json({ purchase: { id: 'purchase-1' }, emailSent }),
	)
	await submit()
	expect(router.push).toHaveBeenCalledWith(page)
})

it("leaves only the visitor's own address to the server", async () => {
	const unchecked = () => document.querySelector('form')!.noValidate
	expect(unchecked()).toBe(true)
	await type('someone..else@example.test')
	expect(unchecked()).toBe(false)
	await type('claimant@example.test')
	expect(unchecked()).toBe(true)
})

it("keeps the browser's check for someone signed out", async () => {
	await act(async () =>
		root.render(
			<PrivateCompOffer
				key="signed-out"
				productId="product-s00zs"
				path="/cohorts/c5-fixture"
			/>,
		),
	)
	const unchecked = () => document.querySelector('form')!.noValidate
	expect(unchecked()).toBe(false)
	await type('first..last@example.test')
	expect(unchecked()).toBe(false)
	await type('')
	expect(unchecked()).toBe(false)
})

it('says when the address is ours', async () => {
	request.mockResolvedValueOnce(
		Response.json({ purchase: null, error: { message: OUR_ADDRESS_REASON } }),
	)
	await submit()
	expect(router.push).not.toHaveBeenCalled()
	const alert = () => document.querySelector('[role=alert]')?.textContent
	expect(alert()).toBe("That's our address. Please use your own.")

	request.mockResolvedValueOnce(Response.json({}))
	await submit()
	expect(alert()).toContain('This seat could not be claimed.')
})

it('takes someone already signed in to the welcome page', async () => {
	request.mockImplementation(async () =>
		Response.json({
			purchase: { id: 'purchase-1' },
			redeemingForCurrentUser: true,
		}),
	)
	await submit()
	expect(router.push).toHaveBeenCalledWith('/welcome?purchaseId=purchase-1')
})

it.each([
	{ purchase: null, error: { message: 'refused' } },
	{ purchase: { id: 'purchase-1' }, error: { message: 'refused' } },
	{},
])('does not treat a refused claim as done: %j', async (answer) => {
	request.mockResolvedValueOnce(Response.json(answer))
	await submit()
	expect(router.push).not.toHaveBeenCalled()
	expect(document.querySelector('[role=alert]')?.textContent).toContain(
		'This seat could not be claimed.',
	)
})
