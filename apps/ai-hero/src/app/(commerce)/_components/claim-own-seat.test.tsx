// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	redeem: vi.fn(),
	refresh: vi.fn(),
	push: vi.fn(),
}))
vi.mock('next/navigation', () => ({
	useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }),
}))
vi.mock('@coursebuilder/commerce-next/utils/redeem-full-price-coupon', () => ({
	redeemFullPriceCoupon: mocks.redeem,
}))

import { ClaimOwnSeat } from './claim-own-seat'

describe('claiming the one seat for yourself', () => {
	let root: Root
	let host: HTMLElement
	const button = () => host.querySelector('button')!
	const click = () => act(async () => button().click())

	beforeEach(async () => {
		vi.clearAllMocks()
		;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{}')),
		)
		host = document.body.appendChild(document.createElement('div'))
		root = createRoot(host)
		await act(async () =>
			root.render(
				<ClaimOwnSeat
					email="buyer@example.test"
					couponId="team"
					productId="course"
					supportEmail="support@example.test"
				/>,
			),
		)
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		host.remove()
		vi.unstubAllGlobals()
	})

	it('claims it with one click, updates the session, then reloads', async () => {
		mocks.redeem.mockResolvedValue({ purchase: { id: 'seat' } })
		await click()
		expect(mocks.redeem).toHaveBeenCalledWith({
			email: 'buyer@example.test',
			couponId: 'team',
			productIds: ['course'],
			sendEmail: false,
		})
		expect(fetch).toHaveBeenCalledWith('/api/auth/session?update')
		expect(mocks.refresh).toHaveBeenCalledOnce()
		// Still busy: a second click would claim a seat that is gone.
		expect(button().disabled).toBe(true)
	})

	it.each([
		['null', async () => null],
		['a refusal', async () => ({ error: { message: 'raw-reason' } })],
		[
			'no answer',
			async () => {
				throw new Error('raw-reason')
			},
		],
	])('says so and lets them try again on %s', async (_, answer) => {
		mocks.redeem.mockImplementation(answer)
		await click()
		expect(host.querySelector('[role=alert]')?.textContent).toContain(
			'support@example.test',
		)
		expect(host.textContent).not.toContain('raw-reason')
		expect(button().disabled).toBe(false)
		expect(mocks.refresh).not.toHaveBeenCalled()
	})

	it.each([
		[1, 'Is this seat for you?'],
		[2, 'Is one of these seats for you?'],
	])('asks about the seats that are left (%i)', async (seatsLeft, question) => {
		await act(async () =>
			root.render(
				<ClaimOwnSeat
					email="buyer@example.test"
					couponId="team"
					productId="course"
					seatsLeft={seatsLeft}
				/>,
			),
		)
		expect(host.querySelector('h2')?.textContent).toBe(question)
	})

	it('opens the welcome page of the new seat when asked', async () => {
		await act(async () =>
			root.render(
				<ClaimOwnSeat
					email="buyer@example.test"
					couponId="team"
					productId="course"
					openWelcome
				/>,
			),
		)
		mocks.redeem.mockResolvedValue({ purchase: { id: 'seat' } })
		await click()
		expect(mocks.push).toHaveBeenCalledWith('/welcome?purchaseId=seat')
		expect(mocks.refresh).not.toHaveBeenCalled()
		expect(button().disabled).toBe(true)
	})

	it('still reloads when the session update fails', async () => {
		mocks.redeem.mockResolvedValue({ purchase: { id: 'seat' } })
		vi.mocked(fetch).mockRejectedValue(new Error('offline'))
		await click()
		expect(mocks.refresh).toHaveBeenCalledOnce()
	})
})
