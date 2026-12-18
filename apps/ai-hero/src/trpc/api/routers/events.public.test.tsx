import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createAppAbility } from '@/ability'
import { useLiveEventToastNotifier } from '@/components/navigation/use-live-event-toast-notifier'
import { toEventDisplayProps } from '@/app/(content)/events/[slug]/_components/event-page-props'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
	const purchase = vi.fn()
	const product = vi.fn()
	const link = vi.fn()
	const resource = vi.fn()
	return {
		purchase,
		product,
		link,
		resource,
		auth: vi.fn(),
		useQuery: vi.fn(),
		useParams: vi.fn(),
		toast: vi.fn(),
		db: {
			query: {
				products: { findMany: product },
				purchases: { findFirst: purchase },
				contentResourceProduct: { findFirst: link },
				contentResource: { findFirst: resource },
			},
			select: () => ({
				from: () => ({ where: async () => [{ quantityAvailable: 10 }] }),
			}),
		},
	}
})

vi.mock('@/db', () => ({ db: mocks.db }))
vi.mock('@/db/schema', () => ({
	products: { id: 'id', quantityAvailable: 'quantityAvailable' },
}))
vi.mock('drizzle-orm', () => ({ eq: vi.fn() }))
vi.mock('@/lib/purchase-count', () => ({
	readCapacityPurchaseCount: async () => 1,
	remainingFromPurchaseCount: (_id: string, cap: number, count: number) =>
		cap - count,
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('@/server/logger', () => ({ log: { warn: vi.fn() } }))
vi.mock('@/lib/emails-query', () => ({}))
vi.mock('@/lib/events-query', () => ({}))
vi.mock('@/emails/basic-email', () => ({ default: () => null }))
vi.mock('@/coursebuilder/send-email', () => ({}))

vi.mock('@/trpc/react', () => ({
	api: { events: { get: { useQuery: mocks.useQuery } } },
}))
vi.mock('next/navigation', () => ({ useParams: mocks.useParams }))
vi.mock('@coursebuilder/ui', () => ({
	useToast: () => ({ toast: mocks.toast }),
}))
vi.mock('@coursebuilder/ui/primitives/toast', () => ({
	ToastAction: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('react', async (original) => ({
	...(await original<typeof import('react')>()),
	useEffect: (effect: React.EffectCallback) => effect(),
}))

import { createTRPCContext } from '../trpc'
import { eventsRouter } from './events'

const startsAt = '2027-01-09T20:00:00.000Z'
const event = {
	id: 'event-1',
	type: 'event',
	fields: {
		slug: 'live-workshop',
		title: 'Live Workshop',
		startsAt,
		state: 'published' as const,
		visibility: 'public' as const,
		body: 'Event description',
		attendeeInstructions: 'Private instructions',
	},
	body: 'Unexpected legacy body',
}

async function getEvents(userId?: string) {
	mocks.auth.mockResolvedValue({
		session: userId ? { user: { id: userId } } : null,
		ability: createAppAbility(),
	})
	const ctx = await createTRPCContext({ headers: new Headers() })
	return eventsRouter.createCaller(ctx).get()
}

describe('public event listing', () => {
	beforeEach(() => {
		vi.resetAllMocks()
		mocks.product.mockResolvedValue([
			{ id: 'product-1', name: 'Workshop Ticket', fields: {} },
		])
		mocks.link.mockResolvedValue({ resourceId: event.id })
		mocks.resource.mockResolvedValue(event)

		const buyerPurchase = {
			id: 'purchase-1',
			userId: 'buyer',
			productId: 'product-1',
			status: 'Valid',
		}
		type Purchase = typeof buyerPurchase
		type Clause = (row: Purchase) => boolean
		mocks.purchase.mockImplementation(
			({
				where,
			}: {
				where: (
					columns: Record<keyof Purchase, keyof Purchase>,
					ops: {
						eq: (column: keyof Purchase, value: string) => Clause
						and: (...clauses: Clause[]) => Clause
					},
				) => Clause
			}) => {
				const matches = where(
					{
						id: 'id',
						userId: 'userId',
						productId: 'productId',
						status: 'status',
					},
					{
						eq: (column, value) => (row) => row[column] === value,
						and:
							(...clauses) =>
							(row) =>
								clauses.every((clause) => clause(row)),
					},
				)
				return [
					buyerPurchase,
					{ ...buyerPurchase, userId: 'other', productId: 'other-product' },
				].find(matches)
			},
		)
	})

	it('returns only the public card to anonymous callers', async () => {
		expect(await getEvents()).toStrictEqual([
			{
				productId: 'product-1',
				productName: 'Workshop Ticket',
				eventId: event.id,
				slug: event.fields.slug,
				title: event.fields.title,
				startsAt,
				quantityAvailable: 9,
				hasPurchased: false,
			},
		])
		expect(mocks.purchase).not.toHaveBeenCalled()
	})

	it('returns true only for the caller who purchased the listed product', async () => {
		expect(await getEvents('buyer')).toEqual([
			expect.objectContaining({ hasPurchased: true }),
		])
		expect(await getEvents('other')).toEqual([
			expect.objectContaining({ hasPurchased: false }),
		])
	})

	it('does not load an unrelated resource when the product has no event link', async () => {
		mocks.link.mockResolvedValue(undefined)
		expect(await getEvents()).toEqual([])
		expect(mocks.resource).not.toHaveBeenCalled()
	})

	it('omits events that are not public', async () => {
		mocks.resource.mockResolvedValue({
			...event,
			fields: { ...event.fields, visibility: 'unlisted' },
		})
		expect(await getEvents()).toEqual([])
	})

	it('projects only display data into the event page client props', () => {
		expect(toEventDisplayProps(event)).toStrictEqual({
			id: event.id,
			fields: {
				slug: event.fields.slug,
				title: event.fields.title,
				startsAt,
				endsAt: undefined,
				timezone: undefined,
			},
		})
	})

	it('renders the title, date, stock and link from the public card', () => {
		mocks.useParams.mockReturnValue({})
		mocks.useQuery.mockReturnValue({
			data: [
				{
					productId: 'product-1',
					productName: 'Workshop Ticket',
					eventId: event.id,
					slug: event.fields.slug,
					title: event.fields.title,
					startsAt,
					quantityAvailable: 9,
					hasPurchased: false,
				},
			],
		})
		useLiveEventToastNotifier()

		expect(mocks.toast).toHaveBeenCalledOnce()
		const [{ description, action }] = mocks.toast.mock.calls[0]!
		expect(renderToStaticMarkup(description)).toContain(
			'<strong class="text-primary">Live Workshop</strong> on January 9th',
		)
		expect(renderToStaticMarkup(description)).toContain('9 spots left.')
		expect(renderToStaticMarkup(action)).toContain(
			'href="/events/live-workshop"',
		)
	})
})
