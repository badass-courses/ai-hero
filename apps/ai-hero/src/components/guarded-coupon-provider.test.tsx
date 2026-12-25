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
vi.mock('next-auth/react', () => ({
	useSession: () => ({ data: null }),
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

describe('opening a link with a code', () => {
	let root: Root
	beforeEach(() => {
		getProductForCode.mockClear()
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		window.history.replaceState({}, '', `/?code=${CODE}`)
		root = createRoot(document.body.appendChild(document.createElement('div')))
	})
	afterEach(async () => {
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
		}
	}

	it('offers the claim when the code is active', async () => {
		expect(await open(free)).toEqual({ claim: true, dead: false })
		expect(getProductForCode.mock.calls).toEqual([[CODE]])
	})

	it.each([
		['inactive', { status: 0 }],
		['any status but 1', { status: 2 }],
		['inactive with every seat taken', { status: 0, usedCount: 5 }],
		['inactive and expired', { status: 0, expires: PAST }],
	])('says the link no longer works when it is %s', async (_name, change) => {
		expect(await open({ ...free, ...change })).toEqual({
			claim: false,
			dead: true,
		})
		expect(document.body.textContent).toMatch(/contact support/i)
	})

	it('can be closed', async () => {
		await open({ ...free, status: 0 })
		await act(async () =>
			document
				.querySelector<HTMLButtonElement>('[role=dialog] button')!
				.click(),
		)
		expect(document.querySelector('[role=dialog]')).toBeNull()
	})

	it.each([
		['an unknown code', null],
		['an active code with every seat taken', { ...free, usedCount: 5 }],
		['an inactive discount', { ...free, status: 0, percentageDiscount: 0.4 }],
		['an inactive sale', { ...free, status: 0, default: true }],
	])('shows neither for %s', async (_name, row) => {
		expect(await open(row)).toEqual({ claim: false, dead: false })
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
