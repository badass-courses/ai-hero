import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getPricingData: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/db', () => ({
	db: {
		query: {
			contentResource: {
				findFirst: async () => ({
					type: 'workshop',
					fields: { title: 'Course', slug: 'course' },
					resources: [],
					resourceProducts: [
						{ product: { id: 'product-1', type: 'self-paced' } },
					],
				}),
			},
		},
	},
}))
vi.mock('@/lib/default-coupon', () => ({ getCachedDefaultCoupon: vi.fn() }))
vi.mock('@/lib/pricing-query', () => ({ getPricingData: mocks.getPricingData }))
vi.mock('@/server/logger', () => ({ log: { warn: vi.fn(), error: vi.fn() } }))

import { Resource } from './resource'

it.each([
	[299, 299, ['$299']],
	[299, 149.5, ['$149.50', '$299']],
	[149.5, 104.65, ['$104.65', '$149.50']],
])(
	'a course listed at %s and sold at %s shows both to the cent',
	async (unitPrice, calculatedPrice, prices) => {
		mocks.getPricingData.mockResolvedValue({
			formattedPrice: { unitPrice, calculatedPrice },
		})
		const html = renderToStaticMarkup(await Resource({ slugOrId: 'course' }))
		expect(html.replace(/<[^>]+>/g, ' ').match(/\$[\d,]+(\.\d+)?/g)).toEqual(
			prices,
		)
	},
)
