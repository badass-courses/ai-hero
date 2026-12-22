import { createMongoAbility } from '@casl/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ event: vi.fn(), auth: vi.fn() }))
vi.mock('next/navigation', () => ({
	notFound: () => {
		throw new Error('not found')
	},
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/db', () => ({ db: {}, courseBuilderAdapter: {} }))
vi.mock('@/db/schema', () => ({ products: {} }))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('@/lib/events-query', () => ({ getEvent: mocks.event }))
vi.mock('@/lib/default-coupon', () => ({ getCachedDefaultCoupon: vi.fn() }))
vi.mock('@/lib/purchase-count', () => ({
	getPurchaseCount: vi.fn(),
	remainingFromPurchaseCount: vi.fn(),
}))
vi.mock('@/lib/pricing-query', () => ({ getPricingData: vi.fn() }))
vi.mock('@/lib/sale-banner', () => ({ getSaleBannerData: vi.fn() }))
vi.mock('@/lib/coupon-display', () => ({ propsForCommerce: vi.fn() }))
vi.mock('@/lib/structured-data', () => ({ StructuredDataScript: () => null }))
vi.mock('@/utils/compile-mdx', () => ({
	compileMDX: async () => ({ content: null }),
}))
vi.mock('@/components/cld-image', () => ({ CldImage: () => null }))
vi.mock('@/components/contributor', () => ({ Contributor: () => null }))
vi.mock('@/components/layout-client', () => ({ default: () => null }))
vi.mock('./_components/event-attendee-instructions', () => ({
	AttendeeInstructions: () => null,
}))
vi.mock('./_components/event-body-with-pricing', () => ({
	EventBodyWithPricing: () => null,
}))
vi.mock('./_components/event-details', () => ({ EventDetails: () => null }))
vi.mock('./_components/event-pricing-widget-container', () => ({
	EventPricingWidgetContainer: () => null,
}))
vi.mock('./_components/event-sidebar', () => ({ EventSidebar: () => null }))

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
