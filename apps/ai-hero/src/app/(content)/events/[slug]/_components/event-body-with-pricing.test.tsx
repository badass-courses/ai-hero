import { expect, it, vi } from 'vitest'

const compile = vi.hoisted(() => vi.fn())
vi.mock('@/utils/compile-mdx', () => ({ compileMDX: compile }))
vi.mock('@/lib/product-slug-map', () => ({
	getActiveProductSlugMap: async () => new Map([['live', 'ticket']]),
}))
vi.mock('@/lib/buy-path/beacons', () => ({}))
vi.mock('@/components/commerce/gated-buy-button', () => ({}))
vi.mock('@/components/mdx/mdx-components', () => ({}))
vi.mock('@/components/pricing/discount-deadline', () => ({}))
vi.mock('@/components/pricing/pricing-inline', () => ({}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing', () => ({}))

import { EventBodyWithPricing } from './event-body-with-pricing'

it.each([
	['anonymous', 'Valid', 10, false],
	['other', 'Valid', 10, false],
	['ticket', 'Restricted', 10, false],
	['ticket', 'Refunded', 10, false],
	['ticket', 'Valid', 0, false],
	['ticket', 'Valid', 10, true],
] as const)('serializes event MDX for %s / %s / %i only when paid', async (productId, status, totalAmount, owns) => {
	const viewerPurchases = productId === 'anonymous' ? [] : [
		{ id: 'PRIVATE_RECEIPT', productId, status, totalAmount },
	]
	compile.mockResolvedValue({ content: null })
	await EventBodyWithPricing({
		rawBody: '<HasPurchased productSlug="live">EVENT_OWNER_ONLY</HasPurchased>',
		viewerPurchases,
		pricingProps: {
			event: {
				id: 'event',
				fields: { slug: 'live', title: 'Live', startsAt: null, endsAt: null, timezone: null },
			},
			quantityAvailable: -1, totalQuantity: -1, purchaseCount: 0,
			availableBonuses: [],
			pricingDataLoader: Promise.resolve({ quantityAvailable: -1, formattedPrice: null, purchaseToUpgrade: null }),
		},
	})
	const [, components] = compile.mock.lastCall!
	for (const selector of [{ productSlug: 'live' }, { productId: 'ticket' }]) {
		const output = components.HasPurchased({ ...selector, children: <span>EVENT_OWNER_ONLY</span> })
		const payload = JSON.stringify({ output })
		expect(payload.includes('EVENT_OWNER_ONLY')).toBe(owns)
		expect(payload).not.toMatch(/purchases|productMap|PRIVATE_RECEIPT/)
	}
})
