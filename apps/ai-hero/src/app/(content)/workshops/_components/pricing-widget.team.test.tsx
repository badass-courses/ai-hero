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
let owned: object[]

beforeEach(() => {
	;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
	quotes = []
	owned = [{ status: 'Valid', product: { id: product.id } }]
	host = document.body.appendChild(document.createElement('div'))
	root = createRoot(host)
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		if (url.startsWith('/api/coursebuilder/purchases'))
			return Response.json(owned)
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

const seats = (status = 'Valid', code = {}, id = product.id) => ({
	status,
	product: { id },
	bulkCouponId: 'team',
	bulkCoupon: { status: 1, maxUses: 5, usedCount: 4, ...code },
})
const place = (status = 'Valid') => ({ status, product: { id: product.id } })
const OFFER =
	"You have a team seat you haven't used yet. You can take it yourself instead of buying again. Use my team seat"

it.each([
	['a team with a seat left', [seats()], true],
	[
		'a regional place, and a team with a seat left',
		[place('Restricted'), seats()],
		true,
	],
	['a team at a regional price', [seats('Restricted')], true],
	['a full team', [seats('Valid', { usedCount: 5 })], false],
	['a team whose code is off', [seats('Valid', { status: 0 })], false],
	['a refunded team', [seats('Refunded')], false],
	['a team on another course', [seats('Valid', {}, 'other')], false],
	['a regional place alone', [place('Restricted')], false],
	['nothing', [], false],
])('sells a place to somebody who has %s', async (_, purchases, offered) => {
	owned = purchases
	await renderFor(false)
	expect(host.querySelector('button[type=submit]')?.textContent).toContain(
		'Buy Now',
	)
	expect(quotes.at(-1)).toMatchObject({ bulk: false, quantity: 1 })
	const notice = host.querySelector('[role=status]')
	expect(notice?.textContent ?? null).toBe(offered ? OFFER : null)
	if (offered)
		expect(notice!.querySelector('a')?.getAttribute('href')).toBe('/team')
})

it('keeps the box away from somebody who has a place and a team', async () => {
	owned = [seats(), place()]
	await renderFor(false)
	expect(host.querySelector('button[type=submit]')).toBeNull()
	expect(host.textContent).not.toContain('Use my team seat')
})

it('does not offer their seat while they buy for a team', async () => {
	owned = [seats()]
	await renderFor(true)
	expect(host.querySelector('#team-seats')).not.toBeNull()
	expect(host.textContent).not.toContain('Use my team seat')
})

it('keeps the personal buy box away from them', async () => {
	await renderFor(false)
	expect(quotes.length).toBeGreaterThan(0)
	expect(host.querySelector('button[type=submit]')).toBeNull()
})
