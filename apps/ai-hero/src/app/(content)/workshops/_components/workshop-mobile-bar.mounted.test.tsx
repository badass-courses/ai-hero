// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	search: '',
	session: 'unauthenticated',
	commerce: { data: undefined as any, isError: false },
	purchases: [] as unknown[],
}))
vi.mock('next/image', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({
	usePathname: () => '/workshops/course',
	useSearchParams: () => new URLSearchParams(mocks.search),
	useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: mocks.session, data: null }),
}))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://www.aihero.dev' },
}))
vi.mock('@/utils/analytics', () => ({ track: vi.fn() }))
vi.mock('@/lib/cta/conversion-intent-actions', () => ({
	completeKnownConversionIntent: vi.fn(),
}))
vi.mock('@/lib/buy-path/beacons', () => ({ BuyPathPricingBeacon: () => null }))
vi.mock('@/components/contributor', () => ({ Contributor: () => null }))
vi.mock('@/components/cta/conversion-intent-form', () => ({
	ConversionIntentForm: () => null,
}))
vi.mock('@/app/(content)/_components/module-progress-provider', () => ({
	useModuleProgress: () => ({ moduleProgress: null }),
}))
vi.mock('./workshop-navigation-provider', () => ({
	useWorkshopNavigation: () => null,
}))
vi.mock('framer-motion', () => ({ useInView: () => false }))
vi.mock('@/trpc/react', () => ({
	api: { pricing: { propsForCommerce: { useQuery: () => mocks.commerce } } },
}))
vi.mock('@coursebuilder/commerce-next/coupons/coupon-context', async () => ({
	CouponContext: (await import('react')).createContext({}),
}))
vi.mock('@coursebuilder/commerce-next/coupons/use-coupon', () => ({
	useCoupon: () => ({
		validCoupon: false,
		redeemableCoupon: false,
		RedeemDialogForCoupon: () => null,
	}),
}))

import { WorkshopPricingClient } from './workshop-pricing'
import { WorkshopSidebar } from './workshop-sidebar'

const PPP = {
	id: 'mc-ppp',
	type: 'ppp',
	status: 1,
	percentageDiscount: 0.75,
	country: 'IN',
}
const product = {
	id: 'product-1',
	name: 'Course',
	status: 1,
	type: 'self-paced',
	quantityAvailable: -1,
	fields: { slug: 'course', state: 'published', visibility: 'public' },
} as any

let root: Root
let host: HTMLElement
/** Stands in for the server: regional, team, coupon and account prices. */
const price = vi.fn()

beforeEach(() => {
	;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
	Object.assign(mocks, {
		search: '',
		session: 'unauthenticated',
		commerce: { data: undefined, isError: false },
		purchases: [],
	})
	price.mockReset().mockImplementation((ask: any) => {
		const regional = ask.merchantCoupon?.type === 'ppp'
		const coupon = ask.couponId === 'coupon-1'
		const each = regional ? 75 : coupon ? 199 : 299
		return {
			id: product.id,
			quantity: ask.quantity,
			unitPrice: 299,
			fullPrice: 299 * ask.quantity,
			calculatedPrice: each * ask.quantity,
			availableCoupons: regional || ask.quantity > 1 ? [] : [PPP],
			appliedMerchantCoupon: regional
				? PPP
				: coupon
					? { id: 'mc-1', type: 'special' }
					: undefined,
			usedCouponId: coupon ? 'coupon-1' : undefined,
		}
	})
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, options?: RequestInit) => {
			if (url.startsWith('/api/coursebuilder/purchases'))
				return Response.json(mocks.purchases)
			if (url !== '/api/coursebuilder/prices-formatted')
				throw new Error(`unexpected ${url}`)
			// A purchases answer that comes after the price is dropped.
			await new Promise((resolve) => setTimeout(resolve, 5))
			const answer = price(JSON.parse(String(options?.body)))
			return answer
				? Response.json(answer)
				: new Response('no price', { status: 503 })
		}),
	)
	host = document.body.appendChild(document.createElement('div'))
	root = createRoot(host)
})
afterEach(async () => {
	await act(async () => root.unmount())
	document.body.replaceChildren()
	vi.unstubAllGlobals()
})

const settle = () =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 20))
	})

async function show(more: Record<string, any> = {}) {
	const props = {
		product: { ...product, ...more },
		products: [{ ...product, ...more }],
		quantityAvailable: more.quantityAvailable ?? -1,
		availableBonuses: [],
		hasPurchasedCurrentProduct: false,
		hasPurchaseRecord: false,
		pricingDataLoader: Promise.resolve({
			formattedPrice: null,
			purchaseToUpgrade: null,
			quantityAvailable: more.quantityAvailable ?? -1,
		}),
	} as any
	await act(async () => {
		root.render(
			<WorkshopSidebar
				workshop={{ fields: { title: 'Course', slug: 'course' } } as any}
				pricingProps={props}
			>
				<React.Suspense>
					<WorkshopPricingClient {...props} />
				</React.Suspense>
			</WorkshopSidebar>,
		)
	})
	await settle()
}

const bar = () => host.querySelector<HTMLElement>('.fixed')!
const card = () => host.querySelector<HTMLElement>('#buy')!
const priceIn = (box: HTMLElement) =>
	box
		.querySelector('button[type="submit"]')
		?.textContent?.match(/\$[\d,.]+/)?.[0]
const order = (box: HTMLElement) =>
	box.querySelector('form')?.getAttribute('action')
const click = async (selector: string) => {
	await act(async () => host.querySelector<HTMLElement>(selector)!.click())
	await settle()
}
/** Both say the same price and post the same order. */
const together = (text: string) => {
	expect(priceIn(card())).toBe(text)
	expect(priceIn(bar())).toBe(text)
	expect(order(card())).toContain('/checkout/stripe')
	expect(order(bar())).toBe(order(card()))
	return new URL(order(bar())!, 'https://x.test').searchParams
}

describe("the phone bar's buy button", () => {
	it('follows the regional box on and off', async () => {
		await show()
		expect(together('$299').get('couponId')).toBeNull()
		expect(bar().textContent).toContain('regional pricing is available')

		await click('#regional-pricing')
		expect(together('$75').get('couponId')).toBe('mc-ppp')
		expect(bar().textContent).not.toContain('regional pricing is available')

		await click('#regional-pricing')
		expect(together('$299').get('couponId')).toBeNull()
		expect(bar().textContent).toContain('regional pricing is available')
	})

	it('follows the team seats, and drops the regional price for them', async () => {
		await show()
		await click('#regional-pricing')
		await click('#team-purchase')
		await settle()
		const seats = together('$1,495')
		expect(seats.get('bulk')).toBe('true')
		expect(seats.get('quantity')).toBe('5')
		expect(seats.get('couponId')).toBeNull()

		await click('#team-purchase')
		expect(together('$299').get('bulk')).toBe('false')
	})

	it('follows a coupon from the link, with the regional box after it', async () => {
		mocks.search = 'coupon=coupon-1'
		mocks.commerce.data = {
			hasPurchasedCurrentProduct: false,
			hasPurchaseRecord: false,
			couponIdFromCoupon: 'coupon-1',
		}
		await show()
		expect(together('$199').get('usedCouponId')).toBe('coupon-1')
		await click('#regional-pricing')
		expect(together('$75').get('couponId')).toBe('mc-ppp')
		await click('#regional-pricing')
		expect(together('$199').get('usedCouponId')).toBe('coupon-1')
	})

	it('offers nothing to buy while the coupon is checked', async () => {
		mocks.search = 'coupon=coupon-1'
		await show()
		expect(bar().textContent).toContain('Checking your coupon…')
		expect(bar().querySelector('form')).toBeNull()

		mocks.commerce = { data: undefined, isError: true }
		await show()
		expect(bar().textContent).toContain('Could not check this coupon.')
		expect(bar().querySelector('form')).toBeNull()
	})

	it('is switched off with the card when there is no price', async () => {
		price.mockReturnValue(null)
		await show()
		for (const box of [card(), bar()]) {
			expect(box.textContent).toContain('Price unavailable')
			expect(
				box.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled,
			).toBe(true)
		}
	})

	it('is switched off with the card when the price cannot be bought', async () => {
		price.mockReturnValue({
			id: product.id,
			quantity: 1,
			unitPrice: 299,
			fullPrice: 299,
			calculatedPrice: 299,
			availableCoupons: [],
			authoritative: { purchasable: false, reasons: [] },
		})
		await show()
		expect(card().querySelector('button[type="submit"]')).toBeNull()
		expect(bar().querySelector('button[type="submit"]')).toBeNull()
		const gates = host.querySelectorAll('[data-purchase-gate]')
		expect(gates).toHaveLength(2)
		expect(gates[0]!.textContent).toBe(gates[1]!.textContent)
	})

	it.each([
		['sold out', { quantityAvailable: 0 }, 'Sold out'],
		[
			'not open yet',
			{ fields: { ...product.fields, openEnrollment: '2999-01-01T00:00:00Z' } },
			'Enrollment isn’t open yet',
		],
		[
			'closed',
			{
				fields: {
					...product.fields,
					openEnrollment: '2020-01-01T00:00:00Z',
					closeEnrollment: '2020-02-01T00:00:00Z',
				},
			},
			'Enrollment is closed',
		],
	])('says so when the course is %s', async (_, more, text) => {
		await show(more)
		expect(bar().textContent).toContain(text)
		expect(bar().querySelector('form')).toBeNull()
	})

	it('goes away with the card for a buyer it finds out has bought', async () => {
		mocks.session = 'authenticated'
		mocks.commerce.data = {
			hasPurchasedCurrentProduct: false,
			hasPurchaseRecord: true,
			userId: 'user-1',
		}
		mocks.purchases = [
			{ id: 'p-1', status: 'Valid', product: { id: product.id } },
		]
		await show()
		for (const box of [card(), bar()])
			expect(box.querySelector('button[type="submit"]')).toBeNull()
	})

	it('offers an owner their invoice, not the course again', async () => {
		mocks.session = 'authenticated'
		mocks.commerce.data = {
			hasPurchasedCurrentProduct: true,
			hasPurchaseRecord: true,
		}
		await show()
		expect(bar().querySelector('a[href="/invoices"]')).not.toBeNull()
		expect(bar().querySelector('form')).toBeNull()
	})
})
