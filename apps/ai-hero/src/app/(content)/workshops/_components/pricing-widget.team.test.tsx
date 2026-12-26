// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('next/image', () => ({ default: () => null }))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'http://localhost:3000' },
}))
vi.mock('@/lib/buy-path/beacons', () => ({ BuyPathPricingBeacon: () => null }))
// The published module imports an extensionless sibling Vitest can't resolve.
vi.mock('@coursebuilder/commerce-next/coupons/coupon-context', async () => ({
	CouponContext: (await import('react')).createContext({}),
}))
vi.mock('@coursebuilder/commerce-next/coupons/use-coupon', () => ({
	useCoupon: () => ({ validCoupon: false }),
}))
vi.mock('@/components/commerce/gated-buy-button', () => ({
	GatedBuyButton: ({ children }: { children: React.ReactNode }) => (
		<button type="submit">{children}</button>
	),
}))
vi.mock('@/components/commerce/product-pricing-features', () => ({
	ProductPricingFeatures: () => null,
}))

import { PricingWidget } from './pricing-widget'

const product = {
	id: 'course',
	name: 'Course',
	status: 1,
	type: 'self-paced',
	fields: { state: 'published', visibility: 'public' },
} as any
const pricingDataLoader = Promise.resolve({
	formattedPrice: null,
	purchaseToUpgrade: null,
	quantityAvailable: -1,
}) as any

let root: Root
let host: HTMLDivElement
let quotes: Array<{ bulk: boolean; quantity: number }>

beforeEach(() => {
	;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
	quotes = []
	host = document.body.appendChild(document.createElement('div'))
	root = createRoot(host)
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		if (url.startsWith('/api/coursebuilder/purchases'))
			return Response.json([{ status: 'Valid', product: { id: product.id } }])
		quotes.push(JSON.parse(String(init?.body)))
		// The price arrives after the purchases, so the kit knows this is an owner.
		await new Promise((done) => setTimeout(done, 20))
		return Response.json({
			fullPrice: 299,
			calculatedPrice: 299,
			unitPrice: 299,
			availableCoupons: [],
		})
	})
})
afterEach(async () => {
	await act(async () => root.unmount())
	host.remove()
	vi.unstubAllGlobals()
})

async function renderFor(teamMode: boolean) {
	await act(async () => {
		root.render(
			<React.Suspense>
				<PricingWidget
					product={product}
					quantityAvailable={-1}
					commerceProps={{ products: [product], userId: 'owner' }}
					hasPurchasedCurrentProduct
					pricingDataLoader={pricingDataLoader}
					teamMode={teamMode}
				/>
			</React.Suspense>,
		)
	})
	for (let i = 0; i < 6; i++)
		await act(async () => {
			await new Promise((done) => setTimeout(done, 30))
		})
}

it('sells team seats, down to one, to somebody who has the course', async () => {
	await renderFor(true)
	const seats = host.querySelector<HTMLInputElement>('#team-seats')
	expect(seats?.value).toBe('5')
	expect(seats?.min).toBe('1')
	expect(host.querySelector('button[type=submit]')?.textContent).toContain(
		'Buy Now',
	)
	expect(quotes.at(-1)).toMatchObject({ bulk: true, quantity: 5 })
})

it('keeps the personal buy box away from them', async () => {
	await renderFor(false)
	expect(quotes.length).toBeGreaterThan(0)
	expect(host.querySelector('button[type=submit]')).toBeNull()
})
