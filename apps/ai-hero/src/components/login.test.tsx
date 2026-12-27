// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signIn } from 'next-auth/react'

const search = vi.hoisted(() => ({ query: '' }))
vi.mock('next/navigation', () => ({
	useSearchParams: () => new URLSearchParams(search.query),
}))

vi.mock('next-auth/react', () => ({
	signIn: vi.fn(),
}))

vi.mock('@/components/brand/icons', () => ({
	Icon: () => null,
}))

vi.mock('@/components/landing/hero-shader', () => ({
	HeroShader: () => null,
}))

vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.com' },
}))

import { Login, requestEmailLogin } from './login'
import { authErrorView } from '@/lib/auth-error-view'

beforeEach(() => {
	vi.clearAllMocks()
	search.query = ''
})

it('says when too many links did not work, above the form', () => {
	const page = () => renderToStaticMarkup(<Login providers={{}} />)
	const sentence =
		'Too many sign-in links didn’t work just now. Wait 10 minutes, then ask for a new link below.'
	expect(page()).not.toContain(sentence)
	search.query = 'error=TooManyLinks'
	expect(page()).toContain(sentence)
})

it.each([
	['NoEmail', 'discord', 'Your Discord account has no email address. Sign in with your email here, then connect Discord.'],
	['UnverifiedEmail', 'discord', 'Your Discord account’s email address isn’t verified. Sign in with your email here, then connect Discord.'],
	['NoEmail', 'github', 'Your GitHub account has no email address. Sign in with your email here, then connect GitHub.'],
	['UncheckedEmail', 'github', 'We couldn’t check the email address of your GitHub account. Try again, or sign in with your email here.'],
	['UnverifiedEmail', 'github', 'Your GitHub account’s email address isn’t verified. Sign in with your email here, then connect GitHub.'],
])('says what to do after %s from %s', (error, provider, sentence) => {
	search.query = `error=${error}&provider=${provider}`
	expect(renderToStaticMarkup(<Login providers={{}} />)).toContain(sentence)
	search.query = `error=${error}&provider=elsewhere`
	const other = renderToStaticMarkup(<Login providers={{}} />)
	expect(other).not.toContain('Your ')
	expect(other).not.toContain('elsewhere')
})

describe('inline email sign-in result', () => {
	it('keeps the successful Auth.js verify-request destination', async () => {
		const url =
			'https://app.example.test/api/auth/verify-request?provider=postmark&type=email'
		vi.mocked(signIn).mockResolvedValue({
			error: undefined,
			code: undefined,
			status: 200,
			ok: true,
			url,
		} as any)
		const navigate = vi.fn()
		expect(
			await requestEmailLogin(
				'postmark',
				'person@example.test',
				'/discord',
				navigate,
			),
		).toBeUndefined()
		expect(signIn).toHaveBeenCalledWith('postmark', {
			email: 'person@example.test',
			callbackUrl: '/discord',
			redirect: false,
		})
		expect(navigate).toHaveBeenCalledWith(url)
	})
	it('shows a rejection and suggestion inline without navigating', async () => {
		vi.mocked(signIn).mockResolvedValue({
			error: 'CredentialsSignin',
			code: 'EmailRejected:other.example.test',
		} as any)
		const navigate = vi.fn()
		expect(
			await requestEmailLogin('postmark', 'person@example.test', '/', navigate),
		).toBe(
			"We can't send a sign-in link to that address. Please use a different email. Did you mean person@other.example.test?",
		)
		expect(navigate).not.toHaveBeenCalled()
	})
	it('says when the address is ours', async () => {
		vi.mocked(signIn).mockResolvedValue({
			error: 'OurAddress',
			ok: true,
			url: 'https://app.example.test/error?error=OurAddress',
		} as any)
		const navigate = vi.fn()
		expect(
			await requestEmailLogin('postmark', 'someone@aihero.dev', '/', navigate),
		).toBe("That's our address. Please use your own.")
		expect(navigate).not.toHaveBeenCalled()
	})
	it('keeps the inactive-recipient message', async () => {
		vi.mocked(signIn).mockResolvedValue({
			error: 'CredentialsSignin',
			code: 'EmailInactive',
		} as any)
		expect(
			await requestEmailLogin('postmark', 'person@example.test', '/', vi.fn()),
		).toBe(authErrorView('EmailInactive').message)
	})
	it.each([
		undefined,
		{ error: 'Configuration' },
		{ error: 'CredentialsSignin', code: 'unexpected' },
	])(
		'shows the generic message for unexpected response %j',
		async (response) => {
			vi.mocked(signIn).mockResolvedValue(response as any)
			expect(
				await requestEmailLogin(
					'postmark',
					'person@example.test',
					'/',
					vi.fn(),
				),
			).toBe(authErrorView(undefined).message)
		},
	)
	it('shows the generic message on client/network exceptions', async () => {
		vi.mocked(signIn).mockRejectedValue(new Error('network'))
		expect(
			await requestEmailLogin('postmark', 'person@example.test', '/', vi.fn()),
		).toBe(authErrorView(undefined).message)
	})
})

describe('OAuth sign-in', () => {
	let root: ReturnType<typeof createRoot>
	let github: HTMLButtonElement
	let discord: HTMLButtonElement

	beforeEach(async () => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		vi.useFakeTimers()
		vi.mocked(signIn).mockImplementation(() => new Promise(() => {}))
		const container = document.createElement('div')
		root = createRoot(container)
		const provider = (id: string, name: string) => ({
			id,
			name,
			type: 'oauth',
			style: { logo: '', bg: '', text: '' },
			signinUrl: `/api/auth/signin/${id}`,
		})
		await act(async () =>
			root.render(
				<Login
					callbackUrl="/discord"
					providers={{
						github: provider('github', 'GitHub'),
						discord: provider('discord', 'Discord'),
					}}
				/>,
			),
		)
		const buttons = Array.from(container.querySelectorAll('button'))
		github = buttons.find((button) => button.textContent?.includes('GitHub'))!
		discord = buttons.find((button) => button.textContent?.includes('Discord'))!
	})

	afterEach(() => {
		act(() => root.unmount())
		vi.useRealTimers()
		vi.restoreAllMocks()
		vi.unstubAllGlobals()
	})

	it('starts only one sign-in for two fast presses', () => {
		act(() => {
			github.click()
			github.click()
		})
		expect(signIn).toHaveBeenCalledOnce()
		expect(signIn).toHaveBeenCalledWith('github', {
			callbackUrl: '/discord',
			redirect: false,
		})
		expect(github.textContent).toContain('Opening GitHub…')
		expect(github.getAttribute('aria-busy')).toBe('true')
		expect(github.disabled).toBe(true)
		expect(discord.disabled).toBe(true)
	})

	it('blocks the other provider before React renders the disabled buttons', () => {
		act(() => {
			discord.click()
			github.click()
		})
		expect(signIn).toHaveBeenCalledOnce()
		expect(discord.textContent).toContain('Opening Discord…')
		expect(discord.getAttribute('aria-busy')).toBe('true')
	})

	const success = {
		ok: true,
		status: 200,
		error: undefined,
		code: undefined,
		url: 'https://provider.example.test/authorize',
	}

	it('keeps both buttons locked while the browser opens the provider', async () => {
		const navigate = vi
			.spyOn(window.location, 'assign')
			.mockImplementation(() => {})
		vi.mocked(signIn).mockResolvedValueOnce(success)
		await act(async () => github.click())
		expect(navigate).toHaveBeenCalledWith(success.url)
		expect(github.disabled).toBe(true)
		expect(discord.disabled).toBe(true)
	})

	function expectRetry() {
		expect(github.disabled).toBe(false)
		expect(discord.disabled).toBe(false)
		expect(github.textContent).not.toContain('Opening')
		act(() => discord.click())
		expect(signIn).toHaveBeenCalledTimes(2)
	}

	it.each(['rejects', 'returns without a URL'])(
		'allows retry when signIn %s',
		async (result) => {
			if (result === 'rejects')
				vi.mocked(signIn).mockRejectedValueOnce(new Error('offline'))
			else
				vi.mocked(signIn).mockResolvedValueOnce({
					error: 'Configuration',
					code: undefined,
					ok: false,
					status: 400,
					url: null,
				})
			await act(async () => github.click())
			expectRetry()
		},
	)

	it('allows retry after a cached page is restored', () => {
		act(() => github.click())
		act(() => {
			window.dispatchEvent(
				Object.assign(new Event('pageshow'), { persisted: true }),
			)
		})
		expectRetry()
	})

	it('allows retry after ten seconds and ignores the late response', async () => {
		const navigate = vi
			.spyOn(window.location, 'assign')
			.mockImplementation(() => {})
		let finish!: (result: typeof success) => void
		vi.mocked(signIn).mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve
			}),
		)
		act(() => github.click())
		act(() => {
			vi.advanceTimersByTime(9999)
		})
		expect(github.disabled).toBe(true)
		act(() => {
			vi.advanceTimersByTime(1)
		})
		expectRetry()
		await act(async () => finish(success))
		expect(navigate).not.toHaveBeenCalled()
		expect(discord.disabled).toBe(true)
	})
})

describe('Login email flow', () => {
	it.each([
		[
			'EmailRejected:other.example.test',
			'Did you mean person@other.example.test?',
		],
		['EmailInactive', authErrorView('EmailInactive').message],
		[
			'SignInLimited',
			'Too many sign-in emails were requested. Check your inbox for the last one, or wait a few minutes and try again.',
		],
		['unexpected', authErrorView(undefined).message],
		[
			'nothing',
			"That's our address. Please use your own.",
			'someone@AIHero.dev',
		],
	])('renders %s inline with the email field', async (code, message, typed?: string) => {
		;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
		const csrfFetch = vi.fn(async () => new Response(null, { status: 503 }))
		vi.stubGlobal('fetch', csrfFetch)
		vi.mocked(signIn).mockResolvedValue({
			error: 'CredentialsSignin',
			code,
		} as any)
		const container = document.createElement('div')
		document.body.appendChild(container)
		const root = createRoot(container)
		try {
			await act(async () =>
				root.render(
					<Login
						previewCsrf={{ initialToken: undefined }}
						providers={{
							postmark: {
								id: 'postmark',
								name: 'Email',
								type: 'email',
								style: { logo: '', bg: '', text: '' },
								signinUrl: '/api/auth/signin/postmark',
							},
						}}
					/>,
				),
			)
			const input = container.querySelector(
				'input[type="email"]',
			) as HTMLInputElement
			await act(async () => {
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					'value',
				)!.set!.call(input, typed ?? 'person@example.test')
				input.dispatchEvent(new Event('input', { bubbles: true }))
			})
			expect(csrfFetch).toHaveBeenCalledWith('/api/auth/csrf', {
				credentials: 'same-origin', cache: 'no-store', redirect: 'error',
			})
			expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false)
			await act(async () => {
				container
					.querySelector('form')!
					.dispatchEvent(
						new Event('submit', { bubbles: true, cancelable: true }),
					)
			})
			expect(
				container.querySelector('[data-email-error]')?.textContent,
			).toContain(message)
			expect(input.getAttribute('aria-invalid')).toBe('true')
			// An address of ours is refused before anything is asked.
			expect(signIn).toHaveBeenCalledTimes(typed ? 0 : 1)
		} finally {
			await act(async () => root.unmount())
			container.remove()
			vi.unstubAllGlobals()
		}
	})
	it('uses the Auth.js client sign-in flow instead of a stale server CSRF token', () => {
		const markup = renderToStaticMarkup(
			<Login
				providers={{
					postmark: {
						id: 'postmark',
						name: 'Email',
						type: 'email',
						style: { logo: '', bg: '', text: '' },
						signinUrl: '/api/auth/signin/postmark',
					},
				}}
				callbackUrl="/discord"
			/>,
		)

		expect(markup).toContain('<form data-form="" method="post"')
		expect(markup).toContain('type="email"')
		expect(markup).toContain('Email me a login link')
		expect(markup).not.toContain('action=')
		expect(markup).not.toContain('name="csrfToken"')
		expect(markup).not.toContain('name="callbackUrl"')
	})
})
