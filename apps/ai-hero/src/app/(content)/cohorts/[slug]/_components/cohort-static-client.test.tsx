// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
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
vi.mock('@/components/pricing/discount-countdown', () => ({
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
		product,
		couponIdFromCoupon,
	}: {
		enrollmentOpenDateString?: string | null
		product?: { id?: string }
		couponIdFromCoupon?: string
	}) => {
		const [price, setPrice] = React.useState<number | null>(null)
		React.useEffect(() => {
			if (!product?.id) return
			let cancelled = false
			void fetch('/api/coursebuilder/prices-formatted', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					productId: product.id,
					quantity: 1,
					couponId: couponIdFromCoupon ?? null,
					autoApplyPPP: false,
				}),
			})
				.then((res) => (res.ok ? res.json() : null))
				.then((data) => {
					if (!cancelled && data?.calculatedPrice != null) {
						setPrice(data.calculatedPrice)
					}
				})
				.catch(() => {})
			return () => {
				cancelled = true
			}
		}, [product?.id, couponIdFromCoupon])
		return (
			<div>
				<div data-rail-open-string="">{enrollmentOpenDateString ?? ''}</div>
				<div data-rail-price="">{price !== null ? `$${price}` : ''}</div>
				<div data-rail-coupon="">{couponIdFromCoupon ?? ''}</div>
			</div>
		)
	},
}))

import { formatOpensIn } from '@/lib/cohort-opening'

import {
	CohortStaticDiscountCountdown,
	CohortStaticDiscountDeadline,
	CohortStaticEnroll,
	CohortStaticEnrollmentGate,
	CohortStaticHasDiscount,
	CohortStaticPricingInline,
	CohortStaticPricingRail,
	CohortStaticSidebar,
	resetLiveCohortPriceCacheForTests,
} from './cohort-static-client'

;(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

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
	let root: Root | null = null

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
		if (root) {
			await act(async () => {
				root?.unmount()
			})
			root = null
		}
		container.remove()
		vi.useRealTimers()
		vi.unstubAllGlobals()
	})

	it('drops pre-expiry discount and displays live post-expiry price when post-expiry refresh succeeds', async () => {
		const expiresIso = '2026-12-21T08:00:00.000Z'
		vi.setSystemTime(new Date('2026-12-21T07:59:55.000Z'))

		mocks.fetch
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({ unitPrice: 299, calculatedPrice: 149 }),
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({ unitPrice: 349, calculatedPrice: 349 }),
			})

		const pricingDataLoader = Promise.resolve({
			formattedPrice: { unitPrice: 299, calculatedPrice: 149 } as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		await act(async () => {
			root!.render(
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

		expect(container.textContent).toContain('Save $150 today')
		expect(container.textContent).toContain('Deadline')
		expect(container.textContent).toContain('Countdown')
		expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
			'$149',
		)

		// Cross expiry instant: pre-expiry fetch is discarded and post-expiry response applies.
		await act(async () => {
			vi.advanceTimersByTime(5_100)
			await Promise.resolve()
		})

		expect(container.textContent).not.toContain('Save $150 today')
		expect(container.textContent).toContain('Regular price')
		expect(container.querySelector('[data-deadline]')).toBeNull()
		expect(container.querySelector('[data-countdown]')).toBeNull()
		expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
			'$349',
		)
	})

	it('discards a pre-expiry live price at expiry and falls back to unitPrice when post-expiry refresh fails', async () => {
		const expiresIso = '2026-12-21T08:00:00.000Z'
		vi.setSystemTime(new Date('2026-12-21T07:59:55.000Z'))

		// Pre-expiry fetch succeeds with $149; post-expiry refresh fails.
		mocks.fetch
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({ unitPrice: 299, calculatedPrice: 149 }),
			})
			.mockRejectedValueOnce(new Error('network error'))

		const pricingDataLoader = Promise.resolve({
			formattedPrice: { unitPrice: 299, calculatedPrice: 149 } as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		await act(async () => {
			root!.render(
				<span data-inline-price="">
					<CohortStaticPricingInline
						type="discounted"
						productId="product-sale-1"
						pricingDataLoader={pricingDataLoader}
						defaultCouponExpiresIso={expiresIso}
					/>
				</span>,
			)
		})

		expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
			'$149',
		)

		// Advance past expiry: pre-expiry $149 must be discarded even though refresh failed.
		await act(async () => {
			vi.advanceTimersByTime(5_100)
			await Promise.resolve()
		})

		expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
			'$299',
		)
	})

	it('immediately suppresses expired sale copy and falls back to unitPrice when cached HTML mounts after expiry', async () => {
		const expiresIso = '2026-12-21T08:00:00.000Z'
		vi.setSystemTime(new Date('2026-12-21T08:01:00.000Z'))
		mocks.fetch.mockRejectedValue(new Error('offline'))

		const pricingDataLoader = Promise.resolve({
			formattedPrice: { unitPrice: 299, calculatedPrice: 149 } as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		await act(async () => {
			root!.render(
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

	it('flips mobile CTA, inline Enroll, CanEnroll, and WaitlistOnly across enrollment open and close instants', async () => {
		const openEnrollment = '2026-12-10T10:00:00.000Z'
		const closeEnrollment = '2026-12-10T10:01:00.000Z'

		vi.setSystemTime(new Date('2026-12-10T09:59:55.000Z'))

		await act(async () => {
			root!.render(
				<div>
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
					<CohortStaticEnrollmentGate
						showWhen="enroll"
						productState="published"
						hasActiveProduct
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						initialPhase="before-open"
					>
						<span data-can-enroll="">Doors are open</span>
					</CohortStaticEnrollmentGate>
					<CohortStaticEnrollmentGate
						showWhen="waitlist"
						productState="published"
						hasActiveProduct
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						initialPhase="before-open"
					>
						<span data-waitlist-only="">Drop your email below</span>
					</CohortStaticEnrollmentGate>
				</div>,
			)
		})

		// 1. Before open: waitlist everywhere
		expect(
			container.querySelector('[data-mobile-cta]')?.getAttribute('data-mobile-cta'),
		).toBe('waitlist')
		expect(container.querySelector('[data-waitlist-form]')).not.toBeNull()
		expect(container.querySelector('[data-buy-btn]')).toBeNull()
		expect(container.querySelector('[data-can-enroll]')).toBeNull()
		expect(container.querySelector('[data-waitlist-only]')).not.toBeNull()

		// 2. Cross openEnrollment (+5.1s -> 10:00:00.100Z): enroll everywhere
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

		// 3. Cross closeEnrollment (+60s -> 10:01:00.100Z): back to waitlist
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
	})

	it('re-arms timers beyond the 24.8-day setTimeout cap for long-lived tabs', async () => {
		const DAY_MS = 24 * 60 * 60 * 1000
		const startMs = Date.parse('2026-12-01T00:00:00.000Z')
		// 35 days until coupon expiry, 40 days until open, 70 days until close (all > 24.8 days)
		const couponExpiresIso = new Date(startMs + 35 * DAY_MS).toISOString()
		const openEnrollment = new Date(startMs + 40 * DAY_MS).toISOString()
		const closeEnrollment = new Date(startMs + 70 * DAY_MS).toISOString()

		vi.setSystemTime(startMs)

		await act(async () => {
			root!.render(
				<div>
					<CohortStaticHasDiscount hasDiscount expiresIso={couponExpiresIso}>
						<span data-long-sale="">Early bird active</span>
					</CohortStaticHasDiscount>
					<CohortStaticSidebar
						cohort={cohortStub}
						productName="Long Tab Cohort"
						productState="published"
						hasActiveProduct
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						initialPhase="before-open"
					>
						<div />
					</CohortStaticSidebar>
				</div>,
			)
		})

		expect(container.querySelector('[data-long-sale]')).not.toBeNull()
		expect(
			container.querySelector('[data-mobile-cta]')?.getAttribute('data-mobile-cta'),
		).toBe('waitlist')

		// Advance 30 days (past the 24.8-day setTimeout cap, before 35-day expiry)
		await act(async () => {
			vi.advanceTimersByTime(30 * DAY_MS)
		})
		expect(container.querySelector('[data-long-sale]')).not.toBeNull()
		expect(
			container.querySelector('[data-mobile-cta]')?.getAttribute('data-mobile-cta'),
		).toBe('waitlist')

		// Advance 5 days + 1s (day 35): coupon expires
		await act(async () => {
			vi.advanceTimersByTime(5 * DAY_MS + 1_000)
		})
		expect(container.querySelector('[data-long-sale]')).toBeNull()
		expect(
			container.querySelector('[data-mobile-cta]')?.getAttribute('data-mobile-cta'),
		).toBe('waitlist')

		// Advance 5 days (day 40): enrollment opens
		await act(async () => {
			vi.advanceTimersByTime(5 * DAY_MS)
		})
		expect(
			container.querySelector('[data-mobile-cta]')?.getAttribute('data-mobile-cta'),
		).toBe('enroll')

		// Advance 30 days (day 70, another > 24.8-day span): enrollment closes
		await act(async () => {
			vi.advanceTimersByTime(30 * DAY_MS)
		})
		expect(
			container.querySelector('[data-mobile-cta]')?.getAttribute('data-mobile-cta'),
		).toBe('waitlist')
	})

	it('hydrates CohortStaticPricingRail and CohortStaticEnroll without hydration warnings when the clock crosses a formatting boundary', async () => {
		// Unmount the default createRoot before using hydrateRoot on a fresh container
		await act(async () => {
			root!.unmount()
		})
		root = null

		const openEnrollment = '2026-12-12T10:00:00.000Z'
		const timezone = 'America/Los_Angeles'

		// Server rendered 48h 1m before open -> "in 3 days (...)"
		const serverNow = new Date('2026-12-10T09:59:00.000Z')
		const serverOpenDateString = formatOpensIn(
			new Date(openEnrollment),
			timezone,
			serverNow,
		)
		expect(serverOpenDateString).toContain('in 3 days')

		const buildTree = () => (
			<div>
				<CohortStaticPricingRail
					cohort={cohortStub}
					product={{ id: 'prod-1', name: 'Cohort' } as any}
					products={[{ id: 'prod-1', name: 'Cohort' } as any]}
					pricingDataLoader={Promise.resolve({} as any)}
					quantityAvailable={-1}
					totalQuantity={-1}
					purchaseCount={0}
					availableBonuses={[]}
					workshops={[]}
					lessonCount={0}
					country="US"
					allowPurchase={false}
					enrollmentOpenDateString={serverOpenDateString}
					openEnrollment={openEnrollment}
					closeEnrollment={undefined}
					initialPhase="before-open"
					timezone={timezone}
				/>
				<CohortStaticEnroll
					productName="Cohort"
					productState="published"
					hasActiveProduct
					openEnrollment={openEnrollment}
					closeEnrollment={undefined}
					timezone={timezone}
					initialPhase="before-open"
					initialOpenDateString={serverOpenDateString}
					enrollButton={<button>Enroll Now</button>}
				/>
			</div>
		)

		vi.setSystemTime(serverNow)
		const serverHtml = renderToString(buildTree())

		// Client hydrates 2 minutes later (47h 59m before open -> "in 2 days (...)")
		const clientNow = new Date('2026-12-10T10:01:00.000Z')
		const expectedClientString = formatOpensIn(
			new Date(openEnrollment),
			timezone,
			clientNow,
		)
		expect(expectedClientString).toContain('in 2 days')
		vi.setSystemTime(clientNow)

		container.innerHTML = serverHtml
		const onRecoverableError = vi.fn()
		const consoleErrorSpy = vi
			.spyOn(console, 'error')
			.mockImplementation(() => {})

		try {
			await act(async () => {
				root = hydrateRoot(container, buildTree(), { onRecoverableError })
			})

			expect(onRecoverableError).not.toHaveBeenCalled()
			expect(consoleErrorSpy).not.toHaveBeenCalled()

			// After mount effect flushes, both surfaces show the updated live string.
			expect(
				container.querySelector('[data-rail-open-string]')?.textContent,
			).toBe(expectedClientString)
			expect(container.textContent).toContain(
				`Enrollment opens ${expectedClientString}`,
			)
		} finally {
			consoleErrorSpy.mockRestore()
		}
	})

	it('refetches buy box rail, inline Enroll price, and inline PricingInline at the coupon deadline', async () => {
		const expiresIso = '2026-12-22T07:59:59.000Z'
		const expiresMs = Date.parse(expiresIso)
		vi.setSystemTime(expiresMs - 5_000)

		// Return $149 before deadline, $299 at/after deadline (mirrors server clock).
		mocks.fetch.mockImplementation(async () => ({
			ok: true,
			json: async () =>
				Date.now() >= expiresMs
					? { unitPrice: 299, fullPrice: 299, calculatedPrice: 299 }
					: { unitPrice: 299, fullPrice: 299, calculatedPrice: 149 },
		}))

		const MountOnlyEnrollPrice = ({ productId }: { productId: string }) => {
			const [price, setPrice] = React.useState<number | null>(null)
			React.useEffect(() => {
				let cancelled = false
				void fetch('/api/coursebuilder/prices-formatted', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ productId, quantity: 1, autoApplyPPP: false }),
				})
					.then((res) => (res.ok ? res.json() : null))
					.then((data) => {
						if (!cancelled && data?.calculatedPrice != null) {
							setPrice(data.calculatedPrice)
						}
					})
				return () => {
					cancelled = true
				}
			}, [productId])
			return (
				<button data-enroll-price="">
					{price !== null ? `Enroll $${price}` : 'Enroll'}
				</button>
			)
		}

		const pricingDataLoader = Promise.resolve({
			formattedPrice: { unitPrice: 299, calculatedPrice: 149 } as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		await act(async () => {
			root!.render(
				<div>
					<CohortStaticPricingRail
						cohort={cohortStub}
						product={{ id: 'product-s00zs', name: 'Cohort' } as any}
						products={[{ id: 'product-s00zs', name: 'Cohort' } as any]}
						pricingDataLoader={pricingDataLoader}
						quantityAvailable={-1}
						totalQuantity={-1}
						purchaseCount={0}
						availableBonuses={[]}
						workshops={[]}
						lessonCount={0}
						country="US"
						allowPurchase
						couponIdFromCoupon="coupon-sale-149"
						enrollmentOpenDateString={null}
						openEnrollment="2026-12-01T00:00:00.000Z"
						closeEnrollment="2027-01-01T00:00:00.000Z"
						initialPhase="open"
						timezone="America/Los_Angeles"
						defaultCouponExpiresIso={expiresIso}
					/>
					<CohortStaticEnroll
						productName="Cohort"
						productState="published"
						hasActiveProduct
						openEnrollment="2026-12-01T00:00:00.000Z"
						closeEnrollment="2027-01-01T00:00:00.000Z"
						timezone="America/Los_Angeles"
						initialPhase="open"
						initialOpenDateString={null}
						defaultCouponExpiresIso={expiresIso}
						enrollButton={<MountOnlyEnrollPrice productId="product-s00zs" />}
					/>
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

		// Before deadline: all three price surfaces show $149.
		expect(container.querySelector('[data-rail-price]')?.textContent).toBe(
			'$149',
		)
		expect(container.querySelector('[data-enroll-price]')?.textContent).toBe(
			'Enroll $149',
		)
		expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
			'$149',
		)
		expect(mocks.fetch).toHaveBeenCalledTimes(3)

		// Advance past deadline: all three price surfaces refetch and flip to $299.
		await act(async () => {
			vi.advanceTimersByTime(5_100)
			await Promise.resolve()
		})

		expect(container.querySelector('[data-rail-price]')?.textContent).toBe(
			'$299',
		)
		expect(container.querySelector('[data-rail-coupon]')?.textContent).toBe('')
		expect(container.querySelector('[data-enroll-price]')?.textContent).toBe(
			'Enroll $299',
		)
		expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
			'$299',
		)
		expect(mocks.fetch).toHaveBeenCalledTimes(6)
	})

	it('refetches all price surfaces when a background-throttled tab returns via visibilitychange or focus after the deadline', async () => {
		const expiresIso = '2026-12-22T07:59:59.000Z'
		const expiresMs = Date.parse(expiresIso)
		vi.setSystemTime(expiresMs - 10_000)

		mocks.fetch.mockImplementation(async () => ({
			ok: true,
			json: async () =>
				Date.now() >= expiresMs
					? { unitPrice: 299, fullPrice: 299, calculatedPrice: 299 }
					: { unitPrice: 299, fullPrice: 299, calculatedPrice: 149 },
		}))

		const MountOnlyEnrollPrice = ({ productId }: { productId: string }) => {
			const [price, setPrice] = React.useState<number | null>(null)
			React.useEffect(() => {
				let cancelled = false
				void fetch('/api/coursebuilder/prices-formatted', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ productId, quantity: 1, autoApplyPPP: false }),
				})
					.then((res) => (res.ok ? res.json() : null))
					.then((data) => {
						if (!cancelled && data?.calculatedPrice != null) {
							setPrice(data.calculatedPrice)
						}
					})
				return () => {
					cancelled = true
				}
			}, [productId])
			return (
				<button data-enroll-price="">
					{price !== null ? `Enroll $${price}` : 'Enroll'}
				</button>
			)
		}

		const pricingDataLoader = Promise.resolve({
			formattedPrice: { unitPrice: 299, calculatedPrice: 149 } as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		const originalVisibility = Object.getOwnPropertyDescriptor(
			Document.prototype,
			'visibilityState',
		)
		let visibilityState: DocumentVisibilityState = 'visible'
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => visibilityState,
		})

		try {
			await act(async () => {
				root!.render(
					<div>
						<CohortStaticHasDiscount hasDiscount expiresIso={expiresIso}>
							<span data-sale-copy="">Save 50%</span>
						</CohortStaticHasDiscount>
						<CohortStaticPricingRail
							cohort={cohortStub}
							product={{ id: 'product-bg-1', name: 'Cohort' } as any}
							products={[{ id: 'product-bg-1', name: 'Cohort' } as any]}
							pricingDataLoader={pricingDataLoader}
							quantityAvailable={-1}
							totalQuantity={-1}
							purchaseCount={0}
							availableBonuses={[]}
							workshops={[]}
							lessonCount={0}
							country="US"
							allowPurchase
							enrollmentOpenDateString={null}
							openEnrollment="2026-12-01T00:00:00.000Z"
							closeEnrollment="2027-01-01T00:00:00.000Z"
							initialPhase="open"
							timezone="America/Los_Angeles"
							defaultCouponExpiresIso={expiresIso}
						/>
						<CohortStaticEnroll
							productName="Cohort"
							productState="published"
							hasActiveProduct
							openEnrollment="2026-12-01T00:00:00.000Z"
							closeEnrollment="2027-01-01T00:00:00.000Z"
							timezone="America/Los_Angeles"
							initialPhase="open"
							initialOpenDateString={null}
							defaultCouponExpiresIso={expiresIso}
							enrollButton={<MountOnlyEnrollPrice productId="product-bg-1" />}
						/>
						<span data-inline-price="">
							<CohortStaticPricingInline
								type="discounted"
								productId="product-bg-1"
								pricingDataLoader={pricingDataLoader}
								defaultCouponExpiresIso={expiresIso}
							/>
						</span>
					</div>,
				)
			})

			expect(container.querySelector('[data-sale-copy]')).not.toBeNull()
			expect(container.querySelector('[data-rail-price]')?.textContent).toBe(
				'$149',
			)
			expect(container.querySelector('[data-enroll-price]')?.textContent).toBe(
				'Enroll $149',
			)
			expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
				'$149',
			)

			// Hide tab and move wall clock past deadline WITHOUT firing timers (browser throttling).
			visibilityState = 'hidden'
			await act(async () => {
				document.dispatchEvent(new Event('visibilitychange'))
				vi.setSystemTime(expiresMs + 60_000)
			})
			expect(container.querySelector('[data-rail-price]')?.textContent).toBe(
				'$149',
			)

			// Return to the tab: visibilitychange -> visible flips and refetches immediately.
			visibilityState = 'visible'
			await act(async () => {
				document.dispatchEvent(new Event('visibilitychange'))
				await Promise.resolve()
			})

			expect(container.querySelector('[data-sale-copy]')).toBeNull()
			expect(container.querySelector('[data-rail-price]')?.textContent).toBe(
				'$299',
			)
			expect(container.querySelector('[data-enroll-price]')?.textContent).toBe(
				'Enroll $299',
			)
			expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
				'$299',
			)
			expect(mocks.fetch).toHaveBeenCalledTimes(6)

			// Also verify window focus alone triggers the flip when timers are throttled.
			await act(async () => {
				root!.unmount()
			})
			resetLiveCohortPriceCacheForTests()
			mocks.fetch.mockClear()
			vi.setSystemTime(expiresMs - 10_000)
			root = createRoot(container)

			await act(async () => {
				root!.render(
					<span data-inline-price="">
						<CohortStaticPricingInline
							type="discounted"
							productId="product-focus-1"
							pricingDataLoader={pricingDataLoader}
							defaultCouponExpiresIso={expiresIso}
						/>
					</span>,
				)
			})
			expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
				'$149',
			)

			await act(async () => {
				vi.setSystemTime(expiresMs + 30_000)
				window.dispatchEvent(new Event('focus'))
				await Promise.resolve()
			})
			expect(container.querySelector('[data-inline-price]')?.textContent).toBe(
				'$299',
			)
			expect(mocks.fetch).toHaveBeenCalledTimes(2)
		} finally {
			if (originalVisibility) {
				Object.defineProperty(
					Document.prototype,
					'visibilityState',
					originalVisibility,
				)
			} else {
				delete (document as { visibilityState?: DocumentVisibilityState })
					.visibilityState
			}
		}
	})
})
