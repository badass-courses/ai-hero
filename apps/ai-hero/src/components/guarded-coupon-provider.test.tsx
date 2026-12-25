// @vitest-environment happy-dom

import * as React from 'react'
import { act } from 'react'
import { getCouponForCode } from '@/lib/coupon-display'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GuardedCouponProvider } from './guarded-coupon-provider'

vi.mock('@/lib/coupon-tries', () => ({ couponTryRefused: async () => false }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({
	useRouter: () => ({ push: vi.fn() }),
	usePathname: () => '/',
	useSearchParams: () => new URLSearchParams(),
}))
const session = vi.hoisted(() => ({ status: 'unauthenticated' }))
vi.mock('next-auth/react', () => ({
	useSession: () => session,
	SessionProvider: ({ children }: { children: React.ReactNode }) => children,
}))

const CODE = 'synthetic-code'
const free = {
	id: CODE,
	code: null,
	createdAt: new Date('2026-10-01T00:00:00Z'),
	expires: null as Date | null,
	fields: {},
	maxUses: 5,
	usedCount: 0,
	default: false,
	merchantCouponId: null,
	status: 1,
	percentageDiscount: 1,
	restrictedToProductId: 'product-1',
}
const getProductForCode = vi.fn(
	async () => ({ id: 'product-1', name: 'Course', fields: {} }) as never,
)
const PAST = new Date('2026-10-02T00:00:00Z')
const nothing = { claim: false, dead: false, used: false, full: false }

describe('opening a link with a code', () => {
	let root: Root
	beforeEach(() => {
		getProductForCode.mockClear()
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		window.history.replaceState({}, '', `/?code=${CODE}`)
		root = createRoot(document.body.appendChild(document.createElement('div')))
	})
	afterEach(async () => {
		session.status = 'unauthenticated'
		await act(async () => root.unmount())
		document.body.innerHTML = ''
		vi.unstubAllGlobals()
	})

	/** The layout's wiring: the app's lookup feeding the package's provider. */
	async function open(row: typeof free | null) {
		await act(async () => {
			root.render(
				<React.Suspense>
					<GuardedCouponProvider
						getProductForCode={getProductForCode}
						getCouponForCode={(code) =>
							getCouponForCode(code, [], {
								getCoupon: async () => row,
							} as never) as never
						}
					>
						<main>the page</main>
					</GuardedCouponProvider>
				</React.Suspense>,
			)
			await new Promise((resolve) => setTimeout(resolve, 50))
		})
		const text = document.body.textContent!
		expect(text).toContain('the page')
		expect(text).not.toContain(CODE)
		return {
			claim: !!document.querySelector('[data-submit]'),
			dead: text.includes('This link no longer works'),
			used: text.includes('This link has already been used'),
			full: text.includes('Every seat on this link has been claimed'),
		}
	}

	it.each([0, 4])(
		'offers the claim with %s of five seats gone',
		async (usedCount) => {
			expect(await open({ ...free, usedCount })).toEqual({
				...nothing,
				claim: true,
			})
			expect(getProductForCode.mock.calls).toEqual([[CODE]])
		},
	)

	const ONE = 'It was good for one person. If that was you, '
	const TEAM = 'If one of them is yours, '
	it.each([
		['one place', 'used', ONE, { maxUses: 1, usedCount: 1 }],
		['one place, used twice', 'used', ONE, { maxUses: 1, usedCount: 2 }],
		[
			'one place, and has expired',
			'used',
			ONE,
			{ maxUses: 1, usedCount: 1, expires: PAST },
		],
		['five seats', 'full', TEAM, { usedCount: 5 }],
		['five seats, used six times', 'full', TEAM, { usedCount: 6 }],
	])(
		'says so when the code is used up: %s',
		async (_name, notice, start, change) => {
			for (const [status, find, href, button] of [
				[
					'unauthenticated',
					'sign in with the email address you used. If not,',
					'/login',
					'Sign in',
				],
				[
					'authenticated',
					"you'll find it in your courses. If not,",
					'/profile#my-courses',
					'My courses',
				],
			] as const) {
				session.status = status
				await act(async () => root.render(null))
				expect(await open({ ...free, ...change })).toEqual({
					...nothing,
					[notice]: true,
				})
				const dialog = document.querySelector('[role=dialog]')!
				expect(dialog.textContent).toContain(start + find)
				expect(dialog.textContent).toMatch(/contact support/i)
				const links = [...dialog.querySelectorAll('a[href^="/"]')]
				expect(
					links.map((link) => [link.getAttribute('href'), link.textContent]),
				).toEqual([[href, button]])
			}
		},
	)

	it('offers to sign in until it knows who is there', async () => {
		session.status = 'loading'
		await open({ ...free, usedCount: 5 })
		expect(document.querySelector('[role=dialog] a[href="/login"]')).toBeTruthy()
	})

	it.each([
		['inactive', { status: 0 }],
		['any status but 1', { status: 2 }],
		['inactive with every seat taken', { status: 0, usedCount: 5 }],
		['inactive and expired', { status: 0, expires: PAST }],
		['expired and unused', { expires: PAST }],
		['expired with seats left', { usedCount: 4, expires: PAST }],
	])('says the link no longer works when it is %s', async (_name, change) => {
		expect(await open({ ...free, ...change })).toEqual({
			...nothing,
			dead: true,
		})
		expect(document.body.textContent).toMatch(/contact support/i)
		expect(document.querySelector('[role=dialog] a[href="/login"]')).toBeNull()
	})

	it.each([
		['inactive', { status: 0 }],
		['used up', { usedCount: 5 }],
	])('can be closed when %s', async (_name, change) => {
		await open({ ...free, ...change })
		await act(async () =>
			document
				.querySelector<HTMLButtonElement>('[role=dialog] button')!
				.click(),
		)
		expect(document.querySelector('[role=dialog]')).toBeNull()
	})

	it.each([
		['an unknown code', null],
		[
			'an expired discount',
			{ ...free, expires: PAST, percentageDiscount: 0.4 },
		],
		['an expired sale', { ...free, expires: PAST, default: true }],
		['a used-up discount', { ...free, usedCount: 5, percentageDiscount: 0.4 }],
		['a used-up sale', { ...free, usedCount: 5, default: true }],
		['an inactive discount', { ...free, status: 0, percentageDiscount: 0.4 }],
		['an inactive sale', { ...free, status: 0, default: true }],
	])('says nothing for %s', async (_name, row) => {
		expect(await open(row)).toEqual(nothing)
	})

	it.each([0, -1])('offers the claim when the limit is %s', async (maxUses) => {
		expect(await open({ ...free, maxUses, usedCount: 9 })).toEqual({
			...nothing,
			claim: true,
		})
	})
})

describe('looking up an inactive code', () => {
	const look = (row: typeof free) =>
		getCouponForCode(CODE, [], { getCoupon: async () => row } as never)

	it('is neither valid nor redeemable when it gave a free place', async () => {
		expect(await look(free)).toMatchObject({
			isValid: true,
			isRedeemable: true,
		})
		expect(await look({ ...free, status: 0 })).toMatchObject({
			isValid: false,
			isRedeemable: false,
		})
	})

	it('leaves a discount as it was', async () => {
		const row = { ...free, percentageDiscount: 0.4 }
		const { status: _on, ...on } = (await look(row))!
		const { status: _off, ...off } = (await look({ ...row, status: 0 }))!
		expect(off).toEqual(on)
	})
})
