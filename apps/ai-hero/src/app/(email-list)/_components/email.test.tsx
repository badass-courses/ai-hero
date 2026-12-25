// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { redirectUrlBuilder } from '@/convertkit'
import { confirmUrl } from '@/lib/confirm-address'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Email } from './email'

const page = vi.hoisted(() => ({ url: '/confirm' }))
vi.mock('next/navigation', () => ({
	useSearchParams: () => new URL(page.url, 'https://example.test').searchParams,
}))

const ADDRESS = 'reader+news@example.test'
let root: Root | undefined
let host: HTMLElement

const show = async (url: string) => {
	page.url = url
	root = createRoot(host)
	await act(async () => root!.render(<Email />))
	return host.textContent
}

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	window.sessionStorage.clear()
	host = document.body.appendChild(document.createElement('div'))
})

afterEach(async () => {
	await act(async () => root?.unmount())
	root = undefined
	host.remove()
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

describe('the address on the confirm page', () => {
	it.each([
		[
			'a form',
			() => redirectUrlBuilder({ email_address: ADDRESS }, '/confirm'),
		],
		['one click', () => confirmUrl(ADDRESS)],
		[
			'the course',
			() =>
				redirectUrlBuilder({ email_address: ADDRESS }, '/confirm', {
					flow: 'course',
				}),
		],
	])('is shown after %s without being in the link', async (_, link) => {
		const url = link()
		expect(url).toMatch(/^\/confirm\?/)
		expect(decodeURIComponent(url)).not.toMatch(/reader|@|example/)
		expect(await show(url)).toBe(ADDRESS)
	})

	it('is read from a link made before', async () => {
		expect(await show(`/confirm?email=${encodeURIComponent(ADDRESS)}`)).toBe(
			ADDRESS,
		)
	})

	it.each(['/confirm', '/confirm?sent=another-tab', '/confirm?email='])(
		'is not guessed for %s',
		async (url) => {
			confirmUrl(ADDRESS)
			expect(await show(url)).toBe('your email address')
		},
	)

	it('is left out, and the link still works, when the tab cannot store it', async () => {
		vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
			throw new Error('denied')
		})
		const url = confirmUrl(ADDRESS)
		expect(url).toBe('/confirm')
		expect(await show(url)).toBe('your email address')
	})

	it('takes over cleanly from the page the server sent', async () => {
		const errors = vi.spyOn(console, 'error')
		page.url = confirmUrl(ADDRESS)
		host.innerHTML = renderToString(<Email />)
		await act(async () => {
			root = hydrateRoot(host, <Email />)
		})
		expect(host.textContent).toBe(ADDRESS)
		expect(errors).not.toHaveBeenCalled()
	})
})
