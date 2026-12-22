import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMongoAbility } from '@casl/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	event: vi.fn(),
	auth: vi.fn(),
	commerce: vi.fn(),
	pricing: vi.fn(),
	inline: vi.fn(),
	widget: vi.fn(),
	sidebar: vi.fn(),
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
	courseBuilderAdapter: { getPurchaseDetails: async () => ({}) },
}))
vi.mock('@/config', () => ({ default: { sameAs: [] } }))
vi.mock('@/db/schema', () => ({ products: {} }))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('@/lib/events-query', () => ({ getEvent: mocks.event }))
vi.mock('@/lib/default-coupon', () => ({ getCachedDefaultCoupon: vi.fn() }))
vi.mock('@/lib/purchase-count', () => ({
	getPurchaseCount: vi.fn(),
	remainingFromPurchaseCount: vi.fn(),
}))
vi.mock('@/lib/pricing-query', () => ({ getPricingData: mocks.pricing }))
vi.mock('@/lib/sale-banner', () => ({ getSaleBannerData: vi.fn() }))
vi.mock('@/lib/coupon-display', () => ({ propsForCommerce: mocks.commerce }))
vi.mock('@/lib/structured-data', () => ({ StructuredDataScript: () => null }))
vi.mock('@/utils/compile-mdx', () => ({
	compileMDX: async (source: string) => ({ content: source }),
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
	EventBodyWithPricing: ({ pricingProps }: { pricingProps: unknown }) => {
		mocks.inline(pricingProps)
		return null
	},
}))
vi.mock('./_components/event-details', () => ({ EventDetails: () => null }))
vi.mock('./_components/event-pricing-widget-container', () => ({
	EventPricingWidgetContainer: mocks.widget,
}))
vi.mock('./_components/event-sidebar', () => ({
	EventSidebar: ({ children, ...props }: { children: ReactNode }) => {
		mocks.sidebar(props)
		return children
	},
}))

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
		location: 'PRIVATE_LOCATION',
		body: 'PRIVATE_BODY',
		solution: 'PRIVATE_SOLUTION',
	}
	const product = {
		id: 'ticket',
		name: 'Ticket',
		type: 'live',
		createdAt: null,
		fields: {
			slug: 'ticket',
			state: 'published',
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
			...event(fields),
			resourceProducts: [{ product }],
		})
		mocks.commerce.mockResolvedValue({ products: [product] })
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

	it('still shows the ticket holder the compiled attendee instructions', async () => {
		mocks.auth.mockResolvedValue({
			session: { user: { id: 'buyer' } },
			ability: createMongoAbility([]),
		})
		mocks.commerce.mockResolvedValue({
			products: [product],
			purchases: [{ id: 'purchase', productId: product.id, status: 'Valid' }],
		})
		renderToStaticMarkup(await EventPage(props()))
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
