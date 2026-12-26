// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FragmentConfirmation } from './fragment-confirmation'

vi.mock('next/link', () => ({
	default: ({
		href,
		children,
	}: {
		href: string
		children: React.ReactNode
	}) => <a href={href}>{children}</a>,
}))
;(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const SITE = 'https://www.example.test'
const ACTION = '/api/auth/magic-link/confirm'
let root: Root
let box: HTMLElement
const go = vi.fn()

async function open(callbackUrl: string | null, signedInEmail?: string | null) {
	const link = new URLSearchParams({
		token: 'one-time-token',
		email: 'Buyer@example.test',
	})
	if (callbackUrl) link.set('callbackUrl', callbackUrl)
	window.location.hash = `#${link}`
	await act(async () => {
		root.render(
			<React.StrictMode>
				<FragmentConfirmation
					action={ACTION}
					signedInEmail={signedInEmail}
					siteUrl={SITE}
					goTo={go}
				/>
			</React.StrictMode>,
		)
	})
}

beforeEach(() => {
	go.mockReset()
	box = document.createElement('div')
	document.body.append(box)
	root = createRoot(box)
})
afterEach(async () => {
	await act(async () => root.unmount())
	box.remove()
	window.location.hash = ''
})

describe('a link opened by somebody signed in as that person', () => {
	it.each([
		[`${SITE}/welcome?purchaseId=purchase-1`, '/welcome?purchaseId=purchase-1'],
		[`${SITE}/transfer/transfer-1`, '/transfer/transfer-1'],
		['https://other.example/welcome', '/'],
		[null, '/'],
	])('goes straight on (%s)', async (callbackUrl, path) => {
		await open(callbackUrl, ' buyer@example.test')
		expect(go.mock.calls).toEqual([[path]])
		// Nothing to press, and the one-time link is not used up.
		expect(box.querySelector('form')).toBeNull()
		expect(window.location.hash).toBe('')
	})
})

it.each([null, undefined, '', 'other@example.test'])(
	'a link opened by anybody else asks first (%s)',
	async (signedInEmail) => {
		await open(`${SITE}/transfer/transfer-1`, signedInEmail)
		expect(go).not.toHaveBeenCalled()
		const form = box.querySelector('form')!
		expect(form.getAttribute('action')).toBe(ACTION)
		expect(
			Object.fromEntries(
				[...form.querySelectorAll('input')].map((i) => [i.name, i.value]),
			),
		).toEqual({
			token: 'one-time-token',
			email: 'Buyer@example.test',
			callbackUrl: `${SITE}/transfer/transfer-1`,
		})
	},
)
