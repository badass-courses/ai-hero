import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMongoAbility } from '@casl/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	event: vi.fn(),
	auth: vi.fn(),
	coupon: vi.fn(),
	defaultCoupon: vi.fn(),
	purchases: vi.fn(),
	product: vi.fn(),
	pricing: vi.fn(),
	inline: vi.fn(),
	bodyProps: vi.fn(),
	widget: vi.fn(),
	sidebar: vi.fn(),
	structured: vi.fn(),
	instructions: vi.fn(),
}))
vi.mock('next/navigation', () => ({
	notFound: () => {
		throw new Error('not found')
	},
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/db', () => ({
	db: { select: () => ({ from: () => ({ where: async () => [] }) }) },
	courseBuilderAdapter: {
		getPurchaseDetails: async () => ({}),
		getPurchasesForUser: mocks.purchases,
		getCoupon: mocks.coupon,
		couponForIdOrCode: mocks.coupon,
		getProduct: mocks.product,
		getPriceForProduct: async () => ({ unitAmount: 89 }),
		getDefaultCoupon: async () => null,
		getMerchantCouponForTypeAndPercent: async () => null,
		availableUpgradesForProduct: async () => [],
	},
}))
vi.mock('@/config', () => ({ default: { sameAs: [] } }))
vi.mock('@/db/schema', () => ({ products: {} }))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('@/lib/events-query', () => ({ getEvent: mocks.event }))
vi.mock('@/lib/default-coupon', () => ({ getCachedDefaultCoupon: mocks.defaultCoupon }))
vi.mock('@/lib/purchase-count', () => ({
	getPurchaseCount: vi.fn(),
	remainingFromPurchaseCount: vi.fn(),
}))
vi.mock('@/lib/pricing-query', () => ({ getPricingData: mocks.pricing }))
vi.mock('@/lib/sale-banner', () => ({ getSaleBannerData: vi.fn() }))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }))
vi.mock('@/lib/products-query', () => ({ getProducts: vi.fn() }))
vi.mock('@/lib/seats-taken-query', () => ({ getSeatsTaken: vi.fn() }))
vi.mock('@/lib/structured-data', () => ({ StructuredDataScript: mocks.structured }))
vi.mock('@/lib/product-slug-map', () => ({
	getActiveProductSlugMap: async () => new Map([['ticket', 'ticket']]),
}))
vi.mock('@/lib/buy-path/beacons', () => ({}))
vi.mock('@/components/commerce/gated-buy-button', () => ({}))
vi.mock('@/components/mdx/mdx-components', () => ({}))
vi.mock('@/components/pricing/discount-deadline', () => ({}))
vi.mock('@/components/pricing/pricing-inline', () => ({}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing', () => ({}))
vi.mock('@/utils/compile-mdx', () => ({
	compileMDX: async (source: string, components?: {
		HasPurchased?: React.ComponentType<{ productId: string; children: ReactNode }>
	}) => {
		const Gate = components?.HasPurchased
		return { content: Gate ? <Gate productId="ticket">EVENT_OWNER_ONLY</Gate> : source }
	},
}))
vi.mock('@/components/cld-image', () => ({ CldImage: () => null }))
vi.mock('@/components/contributor', () => ({ Contributor: () => null }))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('./_components/event-attendee-instructions', () => ({
	AttendeeInstructions: mocks.instructions,
}))
vi.mock('./_components/event-body-with-pricing', () => ({
	// The server compiles the sales body and spreads only pricingProps into Pricing.Root.
	EventBodyWithPricing: (props: React.ComponentProps<typeof import('./_components/event-body-with-pricing').EventBodyWithPricing>) => {
		mocks.bodyProps(props)
		mocks.inline(props.pricingProps)
		return props.rawBody
	},
}))
vi.mock('./_components/event-pricing-widget-container', () => ({
	EventPricingWidgetContainer: mocks.widget,
}))
vi.mock('./_components/event-sidebar', () => ({
	EventSidebar: ({ children, ...props }: { children: ReactNode }) => {
		mocks.sidebar(props)
		return children
	},
}))

const couponTryRefused = vi.hoisted(() => vi.fn(async (_code: unknown) => false))
vi.mock('@/lib/coupon-tries', () => ({ couponTryRefused }))

import { EventPricing } from './_components/event-pricing-server'
import EventPage, { generateMetadata } from './page'

const event = (fields: Record<string, unknown>, deletedAt?: string) => ({
	id: 'event-1',
	type: 'event',
	createdById: 'author',
	deletedAt: deletedAt ?? null,
	fields: {
		title: 'Hidden event',
		slug: 'hidden-event',
		state: 'published',
		visibility: 'public',
		...fields,
	},
})
const props = () => ({
	params: Promise.resolve({ slug: 'hidden-event' }),
	searchParams: Promise.resolve({}),
})
const title = async () =>
	(await generateMetadata(props(), Promise.resolve({}) as any)).title
const pricing = () =>
	EventPricing({
		searchParams: {},
		eventSlug: 'hidden-event',
		children: () => 'pricing',
	})
const signInAs = (author?: string) =>
	mocks.auth.mockResolvedValue({
		session: null,
		ability: createMongoAbility(
			author
				? [
						{
							action: 'update',
							subject: 'Content',
							conditions: { createdById: author },
						},
					]
				: [{ action: 'read', subject: 'Content' }],
		),
	})

describe('event client payloads', () => {
	const fields = {
		attendeeInstructions: 'PRIVATE_INSTRUCTIONS',
		location: 'https://meet.example.test/PRIVATE_LOCATION',
		body: 'PRIVATE_BODY',
		solution: 'PRIVATE_SOLUTION',
	}
	const product = {
		id: 'ticket',
		status: 1,
		name: 'Ticket',
		type: 'live',
		createdAt: null,
		fields: {
			slug: 'ticket',
			state: 'published',
			visibility: 'public',
			body: 'PRIVATE_PRODUCT_BODY',
		},
		resources: [
			{
				resourceId: 'series',
				productId: 'ticket',
				createdAt: null,
				updatedAt: null,
				deletedAt: null,
				resource: {
					type: 'event-series',
					resources: [{ resource: event(fields) }],
				},
			},
		],
	}
	beforeEach(() => {
		vi.clearAllMocks()
		signInAs()
		mocks.event.mockResolvedValue({
			...event({ ...fields, body: 'Public event description' }),
			resourceProducts: [{ product }],
		})
		mocks.purchases.mockResolvedValue([])
		mocks.defaultCoupon.mockResolvedValue(null)
		mocks.coupon.mockResolvedValue(null)
		mocks.product.mockResolvedValue({ ...product, quantityAvailable: -1 })
		mocks.pricing.mockResolvedValue({
			formattedPrice: { ...product, calculatedPrice: 89 },
			purchaseToUpgrade: { product, fields },
		})
	})

	it('keeps content out of signed-out sidebar, inline, widget and render-prop pricing, including deferred prices', async () => {
		renderToStaticMarkup(await EventPage(props()))
		const children = vi.fn()
		await EventPricing({
			eventSlug: 'hidden-event',
			searchParams: {},
			children,
		})
		expect(mocks.instructions).not.toHaveBeenCalled()
		expect(mocks.sidebar).toHaveBeenCalledOnce()
		expect(JSON.stringify(mocks.sidebar.mock.calls)).not.toContain('PRIVATE_')
		for (const boundary of [mocks.inline, mocks.widget, children]) {
			expect(boundary).toHaveBeenCalledOnce()
			const sent = boundary.mock.calls[0]![0]
			const price = await sent.pricingDataLoader
			expect(price.formattedPrice.calculatedPrice).toBe(89)
			expect(sent.product.id).toBe('ticket')
			expect(sent.product.resources).toEqual([])
			expect(price.formattedPrice.resources).toEqual([])
			expect(JSON.stringify({ sent, price })).not.toContain('PRIVATE_')
		}
	})

	it('keeps the public body but not the join link or nested content with real formatted prices', async () => {
		const { getPricingData } = await vi.importActual<
			typeof import('@/lib/pricing-query')
		>('@/lib/pricing-query')
		mocks.pricing.mockImplementationOnce(getPricingData)
		const html = renderToStaticMarkup(await EventPage(props()))
		expect(html).toContain('Public event description')
		expect(html).toContain('Event Details')
		expect(html).not.toContain('PRIVATE_')
		const raw = await mocks.pricing.mock.results[0]!.value
		expect(JSON.stringify(raw.formattedPrice)).toContain('PRIVATE_LOCATION')
		expect(mocks.structured).toHaveBeenCalledTimes(2)
		const serialized = JSON.stringify({
			metadata: await generateMetadata(props(), Promise.resolve({}) as never),
			structuredData: mocks.structured.mock.calls,
			sidebar: mocks.sidebar.mock.calls,
			inline: mocks.inline.mock.calls,
			widget: mocks.widget.mock.calls,
			resolved: await mocks.widget.mock.calls[0]![0].pricingDataLoader,
		})
		expect(serialized).toContain('"calculatedPrice":89')
		expect(serialized).not.toContain('PRIVATE_')
	})

	it('does not let a late-buyer code or URL override publish a draft', async () => {
		mocks.event.mockResolvedValue({
			...event(fields),
			resourceProducts: [{ product: { ...product, fields: { ...product.fields, state: 'draft' } } }],
		})
		mocks.coupon.mockResolvedValue({
			id: 'early', fields: { bypassSoldOut: true }, restrictedToProductId: product.id,
		})
		const searchParams = { code: 'early', allowPurchase: 'true' }
		renderToStaticMarkup(await EventPage({ ...props(), searchParams: Promise.resolve(searchParams) }))
		const children = vi.fn()
		await EventPricing({ eventSlug: 'hidden-event', searchParams, children })
		for (const boundary of [mocks.inline, mocks.sidebar, children]) {
			expect(boundary.mock.calls[0]?.[0].allowPurchase).toBe(false)
		}
		expect(mocks.widget).not.toHaveBeenCalled()
	})

	it('applies a late-buyer code instead of the default sale without forwarding the raw query', async () => {
		const coupon = {
			id: 'late-coupon',
			merchantCoupon: { id: 'late-merchant' },
			restrictedToProductId: product.id,
			fields: { bypassSoldOut: true },
		}
		mocks.coupon.mockResolvedValue(coupon)
		mocks.defaultCoupon.mockResolvedValue({
			defaultCoupon: { id: 'sale', merchantCouponId: 'sale-merchant' },
		})
		const searchParams = { code: 'late-buyer', other: 'PRIVATE_QUERY' }
		renderToStaticMarkup(
			await EventPage({
				...props(),
				searchParams: Promise.resolve(searchParams),
			}),
		)
		const children = vi.fn()
		await EventPricing({ eventSlug: 'hidden-event', searchParams, children })
		expect(mocks.coupon).toHaveBeenCalledWith('late-buyer')
		expect(mocks.pricing).toHaveBeenCalledTimes(2)
		for (const [input] of mocks.pricing.mock.calls) {
			expect(input).toEqual({
				productId: product.id,
				merchantCouponId: 'late-merchant',
				usedCouponId: 'late-coupon',
			})
		}
		for (const boundary of [mocks.inline, mocks.widget, children]) {
			const sent = boundary.mock.calls[0]![0]
			expect(sent.couponFromCode).toMatchObject({
				id: coupon.id,
				isValid: true,
			})
			expect(sent.couponIdFromCoupon).toBe(coupon.id)
			expect(JSON.stringify(sent)).not.toContain('PRIVATE_QUERY')
		}
	})

	const searchParams = { coupon: 'coupon_known' }
	it.each([
		[
			'page',
			async () =>
				void renderToStaticMarkup(
					await EventPage({
						...props(),
						searchParams: Promise.resolve(searchParams),
					}),
				),
		],
		[
			'embedded pricing',
			async () =>
				void (await EventPricing({
					eventSlug: 'hidden-event',
					searchParams,
					children: () => 'pricing',
				})),
		],
	])('does not read a refused ?coupon id on the event %s', async (_name, load) => {
		await load()
		expect(mocks.coupon).toHaveBeenCalledWith({ couponId: 'coupon_known' })

		mocks.coupon.mockClear()
		couponTryRefused.mockResolvedValue(true)
		try {
			await load()
			expect(couponTryRefused).toHaveBeenLastCalledWith('coupon_known')
			expect(mocks.coupon).not.toHaveBeenCalled()
		} finally {
			couponTryRefused.mockResolvedValue(false)
		}
	})

	it.each([
		{ status: 'Refunded' },
		{ status: 'Valid', bulkCouponId: 'unredeemed-team-seats' },
	])(
		'hides attendee details for a non-ticket purchase (%j)',
		async (purchase) => {
			mocks.auth.mockResolvedValue({
				session: { user: { id: 'viewer' } },
				ability: createMongoAbility([]),
			})
			mocks.purchases.mockResolvedValue([
				{ id: 'purchase', productId: product.id, ...purchase },
			])
			expect(renderToStaticMarkup(await EventPage(props()))).not.toContain(
				'PRIVATE_',
			)
			expect(mocks.instructions).not.toHaveBeenCalled()
		},
	)

	it('shows the ticket holder the compiled instructions and join link', async () => {
		mocks.auth.mockResolvedValue({
			session: { user: { id: 'buyer' } },
			ability: createMongoAbility([]),
		})
		mocks.purchases.mockResolvedValue([
			{ id: 'purchase', productId: product.id, status: 'Valid', totalAmount: 89 },
		])
		const html = renderToStaticMarkup(await EventPage(props()))
		// Resolve the real async server child with the props EventPage supplied.
		const { EventBodyWithPricing } = await vi.importActual<
			typeof import('./_components/event-body-with-pricing')
		>('./_components/event-body-with-pricing')
		const body = await EventBodyWithPricing(mocks.bodyProps.mock.calls[0]![0])
		expect(renderToStaticMarkup(body)).toContain('EVENT_OWNER_ONLY')
		expect(mocks.sidebar.mock.calls[0]?.[0].hasPurchased).toBe(true)
		for (const capture of [mocks.inline, mocks.widget]) {
			expect(capture.mock.calls[0]?.[0].hasPurchasedCurrentProduct).toBe(true)
			expect(capture.mock.calls[0]?.[0]).not.toHaveProperty('purchases')
		}
		expect(html).toContain(`href="${fields.location}"`)
		expect(mocks.instructions.mock.calls[0]?.[0]).toEqual({
			attendeeInstructions: fields.attendeeInstructions,
		})
	})
})

const hidden = [
	event({ state: 'draft' }),
	event({ state: 'archived' }),
	event({ state: 'deleted' }),
	event({ visibility: 'private' }),
	event({}, '2026-12-01T00:00:00.000Z'),
]

describe('event page visibility', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it.each(hidden)('404s for the public and other authors: %j', async (row) => {
		mocks.event.mockResolvedValue(row)
		for (const author of [undefined, 'someone-else']) {
			signInAs(author)
			await expect(EventPage(props())).rejects.toThrow('not found')
			expect(await title()).toBeUndefined()
			expect(await pricing()).toBeNull()
		}
	})

	it.each(hidden)('renders for someone who can edit it: %j', async (row) => {
		mocks.event.mockResolvedValue(row)
		signInAs('author')
		await expect(EventPage(props())).resolves.toBeTruthy()
		expect(await title()).toBe('Hidden event')
	})

	it.each(['public', 'unlisted'])(
		'serves a published %s event',
		async (visibility) => {
			mocks.event.mockResolvedValue(event({ visibility }))
			signInAs()
			await expect(EventPage(props())).resolves.toBeTruthy()
			expect(await title()).toBe('Hidden event')
		},
	)
})
