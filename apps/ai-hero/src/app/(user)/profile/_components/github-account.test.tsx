// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'

const { requestGithubAccountLink } = vi.hoisted(() => ({
	requestGithubAccountLink: vi.fn(),
}))
vi.mock('@/lib/oauth-link-actions', () => ({ requestGithubAccountLink }))
vi.mock('@/lib/github-query', () => ({ disconnectGithub: vi.fn() }))

import { githubLinkMessage } from '@/lib/oauth-link-result'

import { GithubAccount } from './github-account'

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	requestGithubAccountLink.mockReset()
})

async function show(props: Parameters<typeof GithubAccount>[0]) {
	const page = document.createElement('div')
	await act(async () => createRoot(page).render(<GithubAccount {...props} />))
	return { page, button: page.querySelector('button')! }
}

it('starts connecting once for two fast presses', async () => {
	requestGithubAccountLink.mockReturnValue(new Promise(() => {}))
	const { button } = await show({ connected: false })
	expect(button.textContent).toBe('Connect')
	await act(async () => button.click())
	await act(async () => button.click())
	expect(requestGithubAccountLink).toHaveBeenCalledOnce()
	expect(button.disabled).toBe(true)

	// Back from GitHub to the page as the browser kept it.
	await act(async () => {
		window.dispatchEvent(
			Object.assign(new Event('pageshow'), { persisted: true }),
		)
	})
	expect(button.disabled).toBe(false)
})

it('says so and can be pressed again when it could not start', async () => {
	requestGithubAccountLink.mockRejectedValue(new Error('no answer'))
	const { page, button } = await show({ connected: false })
	await act(async () => button.click())
	expect(page.textContent).toContain('We couldn’t connect GitHub. Try again.')
	expect(button.disabled).toBe(false)
})

it('says why it did not finish, until GitHub is connected', async () => {
	const message = githubLinkMessage('account-conflict')
	expect(
		(await show({ connected: false, message })).page.textContent,
	).toContain('already connected to another AI Hero account')
	const { page, button } = await show({ connected: true, message })
	expect(button.textContent).toBe('Disconnect')
	expect(page.textContent).not.toContain('another')
})

it.each([undefined, '', 'toString', '<b>', ['denied']])(
	'has nothing to say for %j',
	(result) => {
		expect(githubLinkMessage(result)).toBeNull()
	},
)
