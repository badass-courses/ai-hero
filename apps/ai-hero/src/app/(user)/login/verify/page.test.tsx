import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	cookies: vi.fn(),
	auth: vi.fn(async (): Promise<unknown> => null),
	fragment: vi.fn(),
}))
vi.mock('@/server/auth', () => ({ auth: mocks.auth }))
vi.mock('./fragment-confirmation', async (importActual) => {
	const actual = await importActual<typeof import('./fragment-confirmation')>()
	mocks.fragment.mockImplementation(actual.FragmentConfirmation)
	return { FragmentConfirmation: mocks.fragment }
})

vi.mock('next/headers', () => ({ cookies: mocks.cookies }))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) => children,
}))

import { env } from '@/env.mjs'
import {
	MAGIC_LINK_COOKIE_NAME,
	createMagicLinkGetHandler,
} from '@/server/magic-link-confirmation'

import VerifyMagicLinkPage, { metadata } from './page'

const secret = 'test_nextauth_secret'

async function validCookie() {
	const response = await createMagicLinkGetHandler(vi.fn(), {
		secret,
		now: Date.now(),
	})(
		new Request(
			'https://www.aihero.dev/api/auth/callback/postmark?callbackUrl=https%3A%2F%2Fwww.aihero.dev%2Fwelcome&token=one-time-token&email=learner%40example.com',
		),
	)
	const pair = response.headers.get('set-cookie')!.split(';', 1)[0]!
	return pair.slice(pair.indexOf('=') + 1)
}

describe('magic-link confirmation page', () => {
	it('preserves same-origin form Origin without exposing referrers to third parties', () => {
		expect(metadata.referrer).toBe('same-origin')
	})

	beforeEach(() => {
		mocks.cookies.mockResolvedValue({ get: vi.fn(() => undefined) })
	})

	it('renders only a query-free confirm action for a valid cookie', async () => {
		const value = await validCookie()
		mocks.cookies.mockResolvedValue({
			get: vi.fn((name: string) =>
				name === MAGIC_LINK_COOKIE_NAME ? { value } : undefined,
			),
		})

		const markup = renderToStaticMarkup(await VerifyMagicLinkPage())

		expect(markup).toContain('action="/api/auth/magic-link/confirm"')
		expect(markup).not.toContain('one-time-token')
		expect(markup).not.toContain('learner@example.com')
	})

	it('hands a cookie-less visit to the fragment reader, with no form on the server', async () => {
		const markup = renderToStaticMarkup(await VerifyMagicLinkPage())

		// The server cannot see a fragment, so it renders only the pending state;
		// the client decides between the confirm form and the expired message.
		expect(markup).toContain('Checking your login link')
		expect(markup).not.toContain('<form')
	})

	it('tells the fragment reader who is signed in, and which site this is', async () => {
		for (const email of [undefined, 'learner@example.com']) {
			mocks.fragment.mockClear()
			mocks.auth.mockResolvedValueOnce(email ? { user: { email } } : null)
			renderToStaticMarkup(await VerifyMagicLinkPage())
			expect(mocks.fragment.mock.calls[0]![0]).toEqual({
				action: '/api/auth/magic-link/confirm',
				signedInEmail: email,
				siteUrl: env.NEXT_PUBLIC_URL,
			})
		}
	})
})
