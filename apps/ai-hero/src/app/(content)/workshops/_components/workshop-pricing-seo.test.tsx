import { describe, expect, it, vi } from 'vitest'
import { buildCourseSchema } from '@/lib/course-schema'
import { renderToStaticMarkup } from 'react-dom/server'
import type { WorkshopPageProps } from './workshop-page-props'

const mocks = vi.hoisted(() => ({
	getProduct: vi.fn(),
	getPricingData: vi.fn(),
	products: vi.fn(),
	commerce: vi.fn(),
	coupon: vi.fn(),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }))
vi.mock('@/db', () => ({
	courseBuilderAdapter: { getDefaultCoupon: mocks.coupon },
}))
vi.mock('@/lib/pricing-query', () => ({ getPricingData: mocks.getPricingData }))
vi.mock('@/lib/product-data.server', () => ({ getProduct: mocks.getProduct }))
vi.mock('@/lib/workshops-query', () => ({
	getCachedAllWorkshopProducts: mocks.products,
}))
vi.mock('@coursebuilder/commerce/props-for-commerce', () => ({
	propsForCommerce: mocks.commerce,
}))
import { PublicWorkshopPricing } from './workshop-public-pricing-server'

function Metadata(props: WorkshopPageProps) {
	const data = buildCourseSchema({
		title: 'Synthetic workshop',
		url: 'https://example.test/workshops/synthetic',
		product: props.product,
		quantityAvailable: props.quantityAvailable,
	})
	return (
		<script
			type="application/ld+json"
			dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
		/>
	)
}

describe('workshop SEO pricing slot', () => {
	it('passes the exact same resolved product and stock to metadata and the buy widget without a second fetch', async () => {
		const product = {
			id: 'synthetic',
			status: 1,
			type: 'self-paced',
			fields: { state: 'published', visibility: 'public' },
			price: { unitAmount: 247, fields: {} },
		}
		mocks.products.mockResolvedValue([product])
		mocks.getProduct.mockResolvedValue({
			...product,
			resources: [{ resource: { fields: { location: 'PRIVATE_LOCATION' } } }],
		})
		mocks.getPricingData.mockResolvedValue({
			formattedPrice: { price: 59, discountedPrice: 59 },
			quantityAvailable: 0,
		})
		mocks.coupon.mockResolvedValue(null)
		mocks.commerce.mockResolvedValue({})
		const metadata = vi.fn((props: WorkshopPageProps) => (
			<Metadata {...props} />
		))
		const widget = vi.fn((_props: WorkshopPageProps) => <div>Pricing</div>)
		const markup = renderToStaticMarkup(
			await PublicWorkshopPricing({
				moduleSlug: 'synthetic',
				structuredData: metadata,
				children: widget,
			}),
		)
		expect(markup).toContain('application/ld+json')
		expect(markup).toContain('"price":247')
		expect(markup).not.toContain('"price":59')
		expect(metadata.mock.calls[0]?.[0]).toBe(widget.mock.calls[0]?.[0])
		expect(metadata).toHaveBeenCalledWith(
			expect.objectContaining({
				product: expect.objectContaining({ ...product, resources: [] }),
				quantityAvailable: 0,
			}),
		)
		expect(mocks.getProduct).toHaveBeenCalledTimes(1)
		expect(mocks.getPricingData).toHaveBeenCalledTimes(1)
	})
	it('keeps Course without offers when there is no product and the pricing widget renders nothing', async () => {
		mocks.products.mockResolvedValue([])
		const markup = renderToStaticMarkup(
			await PublicWorkshopPricing({
				moduleSlug: 'missing',
				children: () => null,
				structuredData: (props) => <Metadata {...props} />,
			}),
		)
		expect(markup).toContain('"@type":"Course"')
		expect(markup).not.toContain('"offers"')
	})
})
