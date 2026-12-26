import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const stored = vi.hoisted(() => ({ product: vi.fn(), coupon: vi.fn() }))
vi.mock('@/db', () => ({
	db: { query: { products: { findFirst: stored.product } } },
	courseBuilderAdapter: {
		getProduct: stored.product,
		getCoupon: stored.coupon,
	},
}))
vi.mock('@/lib/coupon-tries', () => ({ couponTryRefused: async () => false }))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: async () => ({ session: null }),
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: {} }))
vi.mock('@/uploadthing/core', () => ({ ourFileRouter: {} }))
vi.mock('@uploadthing/react/next-ssr-plugin', () => ({ NextSSRPlugin: 'div' }))
vi.mock('@/trpc/react', () => ({ TRPCReactProvider: 'div' }))
vi.mock('@/components/feedback-widget/feedback-insert', () => ({
	FeedbackInsert: 'div',
}))
vi.mock('@/components/navigation/promo-bar', () => ({ PromoBar: 'div' }))
vi.mock('@/components/web-vitals', () => ({ WebVitals: 'div' }))
vi.mock('nuqs/adapters/next/app', () => ({ NuqsAdapter: 'div' }))
vi.mock('@/lib/next-offer', () => ({ getNextOfferSafe: async () => null }))
vi.mock('./fonts/fonts', () => ({ geist: {}, geistMono: {}, sourceSerif: {} }))

import { GuardedCouponProvider } from '@/components/guarded-coupon-provider'
import { TIDY_ADDRESS_BOOTSTRAP } from '@/lib/tidy-address'
import { MAGIC_LINK_FRAGMENT_BOOTSTRAP } from '@/server/magic-link-fragment'

import RootLayout from './layout'

type Props = React.ComponentProps<typeof GuardedCouponProvider>

function propsOf<P extends { children?: React.ReactNode }>(
	type: unknown,
	node: React.ReactNode,
): P | undefined {
	for (const child of React.Children.toArray(node)) {
		if (!React.isValidElement<P>(child)) continue
		if (child.type === type) return child.props
		const found = propsOf<P>(type, child.props.children)
		if (found) return found
	}
}

/** The props the layout hands the browser's claim dialog provider. */
const providerProps = (node: React.ReactNode) =>
	propsOf<Props>(GuardedCouponProvider, node)

/** Published, with an event attached that has text only attendees should read. */
const product = {
	id: 'product-1',
	name: 'Live event',
	type: 'live',
	status: 1,
	fields: {
		slug: 'live-event',
		state: 'published',
		visibility: 'public',
		image: { url: 'https://example.test/a.png' },
	},
	resources: [
		{
			resource: {
				id: 'event-1',
				type: 'event',
				fields: { title: 'Event', attendeeInstructions: 'for attendees' },
			},
		},
	],
}

const CODE = 'synthetic-code'
const free = {
	id: CODE,
	createdAt: new Date('2026-10-01T00:00:00Z'),
	expires: null,
	fields: {},
	maxUses: 5,
	usedCount: 0,
	default: false,
	status: 1,
	percentageDiscount: 1,
	restrictedToProductId: 'product-1',
}

it('cleans the address before anything else in the head', async () => {
	const head = propsOf<React.ComponentProps<'head'>>(
		'head',
		await RootLayout({ children: null }),
	)
	const scripts = React.Children.toArray(head?.children) as React.ReactElement<
		React.ComponentProps<'script'>
	>[]
	expect(
		scripts
			.slice(0, 2)
			.map(({ type, props }) => [type, props.dangerouslySetInnerHTML?.__html]),
	).toEqual([
		['script', MAGIC_LINK_FRAGMENT_BOOTSTRAP],
		['script', TIDY_ADDRESS_BOOTSTRAP],
	])
	expect(scripts[1]?.props).not.toHaveProperty('async')
	expect(scripts[1]?.props).not.toHaveProperty('defer')
})

describe('the product lookup the layout gives the browser', () => {
	beforeEach(() => {
		stored.product.mockResolvedValue(product)
		stored.coupon.mockImplementation(async (key: string) =>
			key === CODE ? free : null,
		)
	})

	it('answers a signed-out visitor nothing without a working code', async () => {
		const props = providerProps(await RootLayout({ children: null }))
		expect(await props!.getProductForCode('product-1')).toBeNull()
	})

	it('answers a working code with only what the dialog shows', async () => {
		const props = providerProps(await RootLayout({ children: null }))
		const answer = await props!.getProductForCode(CODE)
		expect(JSON.stringify(answer)).not.toContain('for attendees')
		expect(answer).toStrictEqual({
			id: 'product-1',
			name: 'Live event',
			fields: { image: { url: 'https://example.test/a.png' } },
		})
	})
})
