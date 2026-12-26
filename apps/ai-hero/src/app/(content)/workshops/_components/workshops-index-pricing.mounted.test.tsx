// @vitest-environment happy-dom
import * as React from 'react'
import { act, Suspense, use, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({
	status: 'loading',
	listeners: new Set<() => void>(),
}))
vi.mock('next/navigation', () => ({
	useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next-auth/react', () => ({
	useSession: () => ({
		status: useSyncExternalStore(
			(listener) => {
				session.listeners.add(listener)
				return () => session.listeners.delete(listener)
			},
			() => session.status,
		),
	}),
}))
vi.mock('@/trpc/react', () => ({
	api: {
		pricing: {
			propsForCommerce: { useQuery: () => ({ data: undefined }) },
		},
	},
}))
// Waits for the price the way the real box does.
vi.mock('@/components/commerce/home-pricing-widget', () => ({
	PricingWidget: ({
		pricingDataLoader,
	}: {
		pricingDataLoader: Promise<{ formattedPrice: number }>
	}) => <p>${use(pricingDataLoader).formattedPrice}</p>,
}))

import {
	WorkshopsIndexPricing,
	WorkshopsIndexPricingFallback,
} from './workshops-index-pricing'

const product = { id: 'product-1', fields: { slug: 'course' } } as any

afterEach(() => {
	session.status = 'loading'
	document.body.replaceChildren()
})

it('shows the price once the session is known', async () => {
	;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
	const host = document.body.appendChild(document.createElement('div'))
	const failed = vi.fn()
	const root = createRoot(host, { onUncaughtError: failed })
	const pricingDataLoader = Promise.resolve({ formattedPrice: 299 }) as any
	const props = {
		product,
		pricingDataLoader,
		quantityAvailable: -1,
		initialCommerceProps: { products: [product] } as any,
	}
	await act(async () => {
		root.render(
			// The page's own waiting state holds the price box too.
			<Suspense fallback={<WorkshopsIndexPricingFallback {...props} />}>
				<WorkshopsIndexPricing {...props} />
			</Suspense>,
		)
	})
	expect(host.textContent).toBe('')
	await act(async () => {
		session.status = 'unauthenticated'
		session.listeners.forEach((listener) => listener())
	})
	expect(failed).not.toHaveBeenCalled()
	expect(host.textContent).toContain('$299')
	await act(async () => root.unmount())
})
