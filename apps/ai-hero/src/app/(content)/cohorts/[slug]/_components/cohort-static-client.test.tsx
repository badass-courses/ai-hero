// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	ctaGate: vi.fn(),
	fetch: vi.fn(),
}))

vi.mock('@/hooks/use-cta-gate', () => ({
	useCtaGate: mocks.ctaGate,
}))
vi.mock('@/components/cohort-waitlist-form', () => ({
	WaitlistForm: ({ productName }: { productName: string }) => (
		<div data-waitlist-form={productName}>Join Waitlist</div>
	),
}))
vi.mock('@/components/mdx/mdx-components', () => ({
	DiscountCountdown: ({ date }: { date: Date }) => (
		<span data-countdown={date.toISOString()}>Countdown</span>
	),
}))
vi.mock('@/components/pricing/discount-deadline', () => ({
	DiscountDeadline: ({ expires }: { expires: Date | string | null }) => (
		<span data-deadline={String(expires)}>Deadline</span>
	),
}))
vi.mock('./cohort-sidebar', () => ({
	CohortSidebar: ({
		mobileCta,
		children,
	}: {
		mobileCta: string
		children: React.ReactNode
	}) => <aside data-mobile-cta={mobileCta}>{children}</aside>,
}))
vi.mock('./cohort-pricing-widget-container', () => ({
	CohortPricingWidgetContainer: ({
		enrollmentOpenDateString,
	}: {
		enrollmentOpenDateString?: string | null
	}) => <div data-rail-open-string={enrollmentOpenDateString ?? ''} />,
}))

import {
	CohortStaticCanEnroll,
	CohortStaticDiscountCountdown,
	CohortStaticDiscountDeadline,
	CohortStaticEnroll,
	CohortStaticHasDiscount,
	CohortStaticMetadataSwitch,
	CohortStaticPricingInline,
	CohortStaticSidebar,
	CohortStaticWaitlistOnly,
	resetLiveCohortPriceCacheForTests,
} from './cohort-static-client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
	true

const cohortStub = {
	id: 'cohort-c5',
	type: 'cohort',
	fields: {
		slug: 'software-factories-for-real-engineers-xdy1m',
		title: 'Software Factories for Real Engineers',
		timezone: 'America/Los_Angeles',
	},
	resources: [],
} as any

describe('static cohort client time-boundary transitions', () => {
	let container: HTMLDivElement
	let root: Root

	beforeEach(() => {
		vi.clearAllMocks()
		resetLiveCohortPriceCacheForTests()
		vi.useFakeTimers()
		mocks.ctaGate.mockReturnValue({ subscriber: null, isResolved: true })
		vi.stubGlobal('fetch', mocks.fetch)
		container = document.createElement('div')
		document.body.appendChild(container)
		root = createRoot(container)
	})

	afterEach(async () => {
		await act(async () => {
			root.unmount()
		})
		container.remove()
		vi.useRealTimers()
		vi.unstubAllGlobals()
	})

	it('drops HasDiscount, DiscountDeadline, DiscountCountdown, and $149 inline price across the coupon-expiry instant', async () => {
		const expiresIso = '2026-12-21T08:00:00.000Z'
		// Start 5 seconds before coupon expiry
		vi.setSystemTime(new Date('2026-12-21T07:59:55.000Z'))

		mocks.fetch
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({ unitPrice: 299, calculatedPrice: 149 }),
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({ unitPrice: 299, calculatedPrice: 299 }),
			})

		const pricingDataLoader = Promise.resolve({
			formattedPrice: { unitPrice: 299, calculatedPrice: 149 } as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		await act(async () => {
			root.render(
				<div>
					<CohortStaticHasDiscount
						hasDiscount
						expiresIso={expiresIso}
						fallback={<span data-fallback="">Regular price</span>}
					>
						<span data-sale="">Save $150 today</span>
					</CohortStaticHasDiscount>
					<CohortStaticDiscountDeadline expiresIso={expiresIso} />
					<CohortStaticDiscountCountdown expiresIso={expiresIso} />
					<span data-inline-price="">
						<CohortStaticPricingInline
							type="discounted"
							productId="product-s00zs"
							pricingDataLoader={pricingDataLoader}
							defaultCouponExpiresIso={expiresIso}
						/>
					</span>
				</div>,
			)
		})

		// Before expiry: sale copy, deadline, countdown, and $149 price are shown
		expect(container.textContent).toContain('Save $150 today')
		expect(container.textContent).toContain('Deadline')
		expect(container.textContent).toContain('Countdown')
		expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
			'$149',
		)

		// Advance clock past the exact expiry instant
		await act(async () => {
			vi.advanceTimersByTime(5_100)
			await Promise.resolve()
		})

		expect(container.textContent).not.toContain('Save $150 today')
		expect(container.textContent).toContain('Regular price')
		expect(container.querySelector('[data-deadline]')).toBeNull()
		expect(container.querySelector('[data-countdown]')).toBeNull()
		expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
			'$299',
		)
	})

	it('immediately suppresses expired sale copy and falls back to unitPrice when cached HTML mounts after expiry', async () => {
		const expiresIso = '2026-12-21T08:00:00.000Z'
		// Cached HTML from before expiry, loaded 60s AFTER expiry; live fetch fails
		vi.setSystemTime(new Date('2026-12-21T08:01:00.000Z'))
		mocks.fetch.mockRejectedValue(new Error('offline'))

		const pricingDataLoader = Promise.resolve({
			formattedPrice: { unitPrice: 299, calculatedPrice: 149 } as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		await act(async () => {
			root.render(
				<div>
					<CohortStaticHasDiscount hasDiscount expiresIso={expiresIso}>
						<span>Ended sale text</span>
					</CohortStaticHasDiscount>
					<CohortStaticDiscountDeadline expiresIso={expiresIso} />
					<span data-inline-price="">
						<CohortStaticPricingInline
							type="discounted"
							productId="product-s00zs"
							pricingDataLoader={pricingDataLoader}
							defaultCouponExpiresIso={expiresIso}
						/>
					</span>
				</div>,
			)
		})

		expect(container.textContent).not.toContain('Ended sale text')
		expect(container.querySelector('[data-deadline]')).toBeNull()
		expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
			'$299',
		)
	})

	it('flips mobile CTA, inline Enroll, CanEnroll, WaitlistOnly, and JSON-LD Offer across enrollment open and close instants', async () => {
		const openEnrollment = '2026-12-10T10:00:00.000Z'
		const closeEnrollment = '2026-12-10T10:01:00.000Z'

		// Start 5 seconds before doors open (cached in `before-open`)
		vi.setSystemTime(new Date('2026-12-10T09:59:55.000Z'))

		await act(async () => {
			root.render(
				<div>
					<CohortStaticMetadataSwitch
						productState="published"
						hasActiveProduct
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						initialPhase="before-open"
						withOffer={<script id="server-with-offer" />}
						withoutOffer={<script id="without-offer" />}
						publicOfferSeed={{
							title: 'Software Factories for Real Engineers',
							description: 'Cohort description',
							url: 'https://www.aihero.dev/cohorts/software-factories-for-real-engineers-xdy1m',
							unitAmount: 299,
							quantityAvailable: -1,
							openEnrollment,
							closeEnrollment,
						}}
					/>
					<CohortStaticSidebar
						cohort={cohortStub}
						productName="Software Factories"
						productState="published"
						hasActiveProduct
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						initialPhase="before-open"
					>
						<div />
					</CohortStaticSidebar>
					<CohortStaticEnroll
						productName="Software Factories"
						productState="published"
						hasActiveProduct
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						timezone="America/Los_Angeles"
						initialPhase="before-open"
						initialOpenDateString="in 1 hour"
						enrollButton={<button data-buy-btn="">Enroll Now</button>}
					/>
					<CohortStaticCanEnroll
						productState="published"
						hasActiveProduct
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						initialPhase="before-open"
					>
						<span data-can-enroll="">Doors are open</span>
					</CohortStaticCanEnroll>
					<CohortStaticWaitlistOnly
						productState="published"
						hasActiveProduct
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						initialPhase="before-open"
					>
						<span data-waitlist-only="">Drop your email below</span>
					</CohortStaticWaitlistOnly>
				</div>,
			)
		})

		// 1. Before open: waitlist everywhere, no JSON-LD offer
		expect(
			container.querySelector('[data-mobile-cta]')?.getAttribute('data-mobile-cta'),
		).toBe('waitlist')
		expect(container.querySelector('[data-waitlist-form]')).not.toBeNull()
		expect(container.querySelector('[data-buy-btn]')).toBeNull()
		expect(container.querySelector('[data-can-enroll]')).toBeNull()
		expect(container.querySelector('[data-waitlist-only]')).not.toBeNull()
		expect(container.querySelector('#without-offer')).not.toBeNull()
		expect(container.innerHTML).not.toContain('https://schema.org/InStock')

		// 2. Cross openEnrollment (+5.1s -> 10:00:00.100Z): enroll everywhere + live Offer JSON-LD
		await act(async () => {
			vi.advanceTimersByTime(5_100)
		})

		expect(
			container.querySelector('[data-mobile-cta]')?.getAttribute('data-mobile-cta'),
		).toBe('enroll')
		expect(container.querySelector('[data-buy-btn]')).not.toBeNull()
		expect(container.querySelector('[data-waitlist-form]')).toBeNull()
		expect(container.querySelector('[data-can-enroll]')).not.toBeNull()
		expect(container.querySelector('[data-waitlist-only]')).toBeNull()
		expect(container.innerHTML).toContain('https://schema.org/InStock')
		expect(container.innerHTML).toContain('"price":299')

		// 3. Cross closeEnrollment (+60s -> 10:01:00.100Z): back to waitlist, JSON-LD offer dropped
		await act(async () => {
			vi.advanceTimersByTime(60_000)
		})

		expect(
			container.querySelector('[data-mobile-cta]')?.getAttribute('data-mobile-cta'),
		).toBe('waitlist')
		expect(container.querySelector('[data-buy-btn]')).toBeNull()
		expect(container.querySelector('[data-waitlist-form]')).not.toBeNull()
		expect(container.querySelector('[data-can-enroll]')).toBeNull()
		expect(container.querySelector('[data-waitlist-only]')).not.toBeNull()
		expect(container.querySelector('#without-offer')).not.toBeNull()
		expect(container.innerHTML).not.toContain('https://schema.org/InStock')
	})
})
