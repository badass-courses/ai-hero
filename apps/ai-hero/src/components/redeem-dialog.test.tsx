// @vitest-environment happy-dom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { OUR_ADDRESS_MESSAGE, OUR_ADDRESS_REASON } from '@/lib/login-email'

import RedeemDialog from '@coursebuilder/commerce-next/pricing/redeem-dialog'

// The package's real dialog and its real request. Only the network is made up.
const router = vi.hoisted(() => ({ push: vi.fn() }))
const viewer = vi.hoisted(() => ({ email: 'friend@example.test' }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/headers', () => ({
	headers: async () => new Headers({ cookie: 'session=synthetic' }),
}))
vi.mock('next/navigation', () => ({
	useRouter: () => router,
	usePathname: () => '/',
	useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next-auth/react', () => ({
	useSession: () => ({ data: { user: { email: viewer.email } } }),
}))

const CODE = 'synthetic-code'
const json = (body: unknown, status = 200) => Response.json(body, { status })
const claimed = (redeemingForCurrentUser = false) =>
	json({ purchase: { id: 'purchase-1' }, redeemingForCurrentUser })

describe('claim dialog', () => {
	const request = vi.fn<unknown[], Promise<Response>>()
	let root: Root

	beforeEach(async () => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		vi.stubGlobal('fetch', request)
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const element = document.body.appendChild(document.createElement('div'))
		root = createRoot(element)
		await render()
	})
	const render = () =>
		act(async () =>
			root.render(
				<RedeemDialog
					open
					couponId={CODE}
					product={{ id: 'product-1', name: 'Course', fields: {} } as never}
				/>,
			),
		)
	afterEach(async () => {
		await act(async () => root.unmount())
		document.body.innerHTML = ''
		request.mockReset()
		router.push.mockReset()
		viewer.email = 'friend@example.test'
		vi.restoreAllMocks()
		vi.unstubAllGlobals()
	})

	const button = () =>
		document.querySelector<HTMLButtonElement>('[data-submit]')!
	const alert = () => document.querySelector('[role=alert]')?.textContent
	async function press() {
		const before = request.mock.calls.length
		await act(async () => {
			button()
				.closest('form')!
				.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
			await vi.waitFor(() =>
				expect(request.mock.calls.length).toBeGreaterThan(before),
			)
			await new Promise((resolve) => setTimeout(resolve, 20))
		})
	}

	it.each<[string, () => Response | Promise<never>]>([
		['a plain string', () => json(`something broke: ${CODE}`, 400)],
		['null, when the last place just went', () => json(null)],
		[
			'an error with a message',
			() => json({ purchase: null, error: { message: `refused-${CODE}` } }),
		],
		['an error with no message', () => json({ purchase: null, error: {} })],
		['neither a purchase nor an error', () => json({})],
		['an empty body', () => new Response('', { status: 500 })],
		[
			'a page instead of JSON',
			() => new Response(`<html>${CODE}</html>`, { status: 502 }),
		],
		['a dropped connection', () => Promise.reject(new Error(`lost ${CODE}`))],
	])('can be pressed again after %s', async (_name, answer) => {
		request.mockImplementationOnce(async () => answer())
		await press()

		expect(alert()).toContain(
			'We were unable to redeem a seat for this account. If the issue persists, please reach out to support.',
		)
		expect(alert()).toContain('friend@example.test')
		expect(document.body.textContent).not.toMatch(
			new RegExp(`${CODE}|something broke|refused|undefined|<html>`),
		)
		expect(button().disabled).toBe(false)
		expect(button().textContent).toBe('Yes, Claim License')

		request.mockResolvedValueOnce(claimed())
		await press()
		expect(router.push).toHaveBeenCalledWith(
			'/thanks/redeem?purchaseId=purchase-1',
		)
		expect(button()).toBeNull()
	})

	it.each([
		[true, '/thanks/redeem?purchaseId=purchase-1'],
		[false, '/thanks/redeem?purchaseId=purchase-1&email=unsent'],
	])('finishes the claim when emailSent is %s', async (emailSent, page) => {
		request.mockResolvedValueOnce(
			json({ purchase: { id: 'purchase-1' }, emailSent }),
		)
		await press()
		expect(router.push).toHaveBeenCalledWith(page)
		expect(button()).toBeNull()
	})

	it("passes on the visitor's cookies, so the route sees who is signed in", async () => {
		request.mockResolvedValueOnce(claimed())
		await press()
		const [url, init] = request.mock.calls[0] as [string, RequestInit]
		expect(url).toMatch(/\/api\/coursebuilder\/redeem\/coupon$/)
		expect(new Headers(init.headers).get('cookie')).toBe('session=synthetic')
	})

	it('can be closed after a failed claim', async () => {
		request.mockResolvedValueOnce(json('something broke', 400))
		await press()
		await act(async () =>
			document.querySelector<HTMLButtonElement>('[data-cancel]')!.click(),
		)
		expect(button()).toBeNull()
	})

	it.each([
		'already-purchased-friend@example.test',
		'team-seat-redemption-already-claimed',
	])('says when the person already has access: %s', async (message) => {
		request.mockResolvedValueOnce(
			json({
				purchase: null,
				error: { message },
			}),
		)
		await press()
		expect(alert()).toContain(
			'This email address already has access to this product. Sign in with it to start.',
		)
	})

	it('says when the address is ours', async () => {
		request.mockResolvedValueOnce(
			json({ purchase: null, error: { message: OUR_ADDRESS_REASON } }),
		)
		await press()
		expect(alert()).toContain(OUR_ADDRESS_MESSAGE)
		expect(button().disabled).toBe(false)
	})

	it("says the seat is saved when its access isn't there yet", async () => {
		vi.stubEnv('NEXT_PUBLIC_SUPPORT_EMAIL', 'support@example.test')
		request.mockResolvedValueOnce(
			json({
				purchase: null,
				error: { message: 'team-seat-access-not-ready' },
			}),
		)
		await press()
		expect(alert()).toContain('Your seat is saved for friend@example.test.')
		expect(alert()).toContain('please contact support at support@example.test.')
		expect(alert()).not.toMatch(/already has access|unable to redeem/)
		expect(button().disabled).toBe(false)
		vi.unstubAllEnvs()
	})

	describe.each([
		'a..b.@example.test',
		'first last@example.test',
		'first@example',
	])('an account whose own address is %s', (address) => {
		beforeEach(async () => {
			await act(async () => root.unmount())
			viewer.email = address
			root = createRoot(
				document.body.appendChild(document.createElement('div')),
			)
			await render()
		})
		const input = () => document.querySelector<HTMLInputElement>('#email')!
		const type = (value: string) =>
			act(async () => {
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					'value',
				)!.set!.call(input(), value)
				input().dispatchEvent(new Event('input', { bubbles: true }))
			})

		it('can claim with it', async () => {
			expect(input().form!.noValidate).toBe(true)
			request.mockResolvedValueOnce(claimed(true))
			await press()
			const [, init] = request.mock.calls[0] as [string, RequestInit]
			expect(JSON.parse(String(init.body)).email).toBe(address)
		})

		it('still has any other address checked', async () => {
			await type('someone..else.@example.test')
			expect(input().form!.noValidate).toBe(false)
			await act(async () => {
				input().form!.dispatchEvent(
					new Event('submit', { bubbles: true, cancelable: true }),
				)
				await new Promise((resolve) => setTimeout(resolve, 20))
			})
			expect(request).not.toHaveBeenCalled()
		})
	})

	it('finishes the claim when refreshing the session fails', async () => {
		request
			.mockResolvedValueOnce(claimed(true))
			.mockRejectedValueOnce(new Error('offline'))
		await press()
		expect(router.push).toHaveBeenCalledWith('/welcome?purchaseId=purchase-1')
		expect(button()).toBeNull()
	})
})
