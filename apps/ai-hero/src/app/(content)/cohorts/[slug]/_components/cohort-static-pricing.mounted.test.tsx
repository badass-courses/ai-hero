// @vitest-environment happy-dom
import * as React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { observable } from '@trpc/server/observable'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Runtime-only shims (mirrors workshop-pricing.mounted.test.tsx): never mock
// CohortPricingWidgetContainer, PricingWidget, Pricing.Root, CardPrice,
// CheckoutSurveyBuyButton, or CohortEnrollPrice.
vi.mock('next/image', () => ({ default: () => null }))
vi.mock('next/link', () => ({
	default: ({
		children,
		href,
		...props
	}: {
		children?: React.ReactNode
		href: string
	}) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
}))
vi.mock('next/navigation', () => ({
	usePathname: () => '/cohorts/software-factories-for-real-engineers-xdy1m',
	useSearchParams: () => new URLSearchParams(),
	useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: 'unauthenticated', data: null }),
}))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://www.aihero.dev' },
}))
vi.mock('@/utils/analytics', () => ({ track: vi.fn() }))
// Server-action RPC module ('use server'): Next replaces this with a client
// fetch proxy in browser builds; Vitest evaluates the raw server file instead.
vi.mock('@/lib/cta/conversion-intent-actions', () => ({
	completeKnownConversionIntent: vi.fn(),
	finalizeAnonymousConversionIntent: vi.fn(),
}))
// The published coupon-context module imports an extensionless sibling that
// Node's Vitest loader cannot resolve. Keep only its inert context boundary.
vi.mock('@coursebuilder/commerce-next/coupons/coupon-context', async () => ({
	CouponContext: (await import('react')).createContext({}),
}))
vi.mock('@coursebuilder/commerce-next/coupons/use-coupon', () => ({
	useCoupon: (coupon?: { isValid?: boolean }) => ({
		validCoupon: Boolean(coupon?.isValid),
		redeemableCoupon: false,
		RedeemDialogForCoupon: () => null,
	}),
}))

import { PricingInline } from '@/components/pricing/pricing-inline'
import {
	resolveCohortViewCouponGate,
	resolvePricingLoaderCoupon,
} from '@/lib/pricing-decisions'
import { api } from '@/trpc/react'
import { formatPricesForProduct } from '@coursebuilder/commerce'

import {
	CohortEnrollPricingButton,
	CohortLivePricingRail,
	CohortStaticDiscountCountdown,
	CohortStaticDiscountDeadline,
	CohortStaticEnroll,
	CohortStaticHasDiscount,
	CohortStaticPricingInline,
	CohortStaticPricingRail,
	resetLiveCohortPriceCacheForTests,
} from './cohort-static-client'

;(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const COHORT = {
	id: 'cohort-c5',
	type: 'cohort',
	fields: {
		slug: 'software-factories-for-real-engineers-xdy1m',
		title: 'Software Factories for Real Engineers',
		timezone: 'America/Los_Angeles',
		startsAt: '2027-01-10T17:00:00.000Z',
		endsAt: '2027-01-17T17:00:00.000Z',
	},
	resources: [],
} as any

const PRODUCT = {
	id: 'product-s00zs',
	name: 'Software Factories for Real Engineers',
	type: 'cohort',
	status: 1,
	quantityAvailable: -1,
	fields: {
		state: 'published',
		visibility: 'public',
		openEnrollment: '2026-12-01T00:00:00.000Z',
		closeEnrollment: '2027-01-01T00:00:00.000Z',
	},
} as any

function makeQuote(calculatedPrice: number, expiresIso?: string) {
	return {
		id: PRODUCT.id,
		unitPrice: 299,
		fullPrice: 299,
		calculatedPrice,
		quantity: 1,
		appliedMerchantCoupon:
			calculatedPrice < 299
				? {
						id: 'mc-sale-149',
						type: 'special',
						percentageDiscount: 0.5,
					}
				: undefined,
		defaultCoupon:
			calculatedPrice < 299 && expiresIso
				? {
						id: 'coupon-sale-149',
						expires: expiresIso,
					}
				: undefined,
		usedCouponId: calculatedPrice < 299 ? 'coupon-sale-149' : undefined,
		availableCoupons: [],
	}
}

function makeCodeQuote(calculatedPrice: number) {
	return {
		id: PRODUCT.id,
		unitPrice: 299,
		fullPrice: 299,
		calculatedPrice,
		quantity: 1,
		appliedMerchantCoupon: {
			id: 'mc-code-199',
			type: 'special',
			percentageDiscount: 0.33,
		},
		usedCouponId: 'coupon-code-199',
		availableCoupons: [],
	}
}

function makeProviders({ children }: { children: React.ReactNode }) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	})
	const trpcClient = api.createClient({
		links: [
			() =>
				({ op }) =>
					observable((observer) => {
						if (op.path === 'convertkit.checkoutSurveyAnswer') {
							observer.next({ result: { type: 'data', data: { answer: null } } })
							observer.complete()
							return
						}
						if (op.path === 'ability.getSubscriberForCtaGating') {
							observer.next({ result: { type: 'data', data: null } })
							observer.complete()
							return
						}
						observer.next({ result: { type: 'data', data: null } })
						observer.complete()
					}),
		],
	})
	return (
		<api.Provider client={trpcClient} queryClient={queryClient}>
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		</api.Provider>
	)
}

async function flushMicrotasks(rounds = 6) {
	for (let i = 0; i < rounds; i++) {
		await Promise.resolve()
	}
}

describe('real rail and real inline Enroll integration across coupon expiry', () => {
	let container: HTMLDivElement
	let root: Root | null = null
	let fetchMock: ReturnType<typeof vi.fn>

	beforeEach(() => {
		vi.clearAllMocks()
		resetLiveCohortPriceCacheForTests()
		vi.useFakeTimers()
		process.env.NEXT_PUBLIC_URL = 'https://www.aihero.dev'
		vi.spyOn(navigator, 'sendBeacon').mockReturnValue(true)
		fetchMock = vi.fn()
		vi.stubGlobal('fetch', fetchMock)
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
		vi.restoreAllMocks()
	})

	function renderRealSurfaces(expiresIso: string) {
		const pricingDataLoader = Promise.resolve({
			formattedPrice: makeQuote(149, expiresIso) as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		return (
			<React.Suspense fallback={null}>
				{makeProviders({
					children: (
						<div>
							<div data-test-sale-copy="">
								<CohortStaticHasDiscount
									hasDiscount
									expiresIso={expiresIso}
									fallback={<span>Regular price</span>}
								>
									<span>Save 50% today</span>
								</CohortStaticHasDiscount>
								<CohortStaticDiscountDeadline
									format="short"
									expiresIso={expiresIso}
								/>
								<CohortStaticDiscountCountdown expiresIso={expiresIso} />
							</div>
							<section data-test-rail="">
								<CohortStaticPricingRail
									cohort={COHORT}
									product={PRODUCT}
									products={[PRODUCT]}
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
									openEnrollment={PRODUCT.fields.openEnrollment}
									closeEnrollment={PRODUCT.fields.closeEnrollment}
									initialPhase="open"
									timezone="America/Los_Angeles"
									defaultCouponExpiresIso={expiresIso}
								/>
							</section>
							<section data-test-inline-enroll="">
								<CohortStaticEnroll
									productName={PRODUCT.name}
									productState={PRODUCT.fields.state}
									hasActiveProduct
									openEnrollment={PRODUCT.fields.openEnrollment}
									closeEnrollment={PRODUCT.fields.closeEnrollment}
									timezone="America/Los_Angeles"
									initialPhase="open"
									initialOpenDateString={null}
									defaultCouponExpiresIso={expiresIso}
									enrollPricingProps={{
										cohort: COHORT,
										product: PRODUCT,
										products: [PRODUCT],
										pricingDataLoader,
										quantityAvailable: -1,
										totalQuantity: -1,
										purchaseCount: 0,
										availableBonuses: [],
										country: 'US',
										allowPurchase: true,
										couponIdFromCoupon: 'coupon-sale-149',
										hasPurchasedCurrentProduct: false,
										existingPurchase: null,
										userId: undefined,
										organizationId: null,
										label: 'Reserve Your Spot',
									}}
								/>
							</section>
						</div>
					),
				})}
			</React.Suspense>
		)
	}

	it('renders $149 before the deadline, then refetches and shows $299 after the deadline on both real rail and real inline Enroll without stale coupons', async () => {
		const expiresIso = '2026-12-22T07:59:59.000Z'
		const expiresMs = Date.parse(expiresIso)
		vi.setSystemTime(expiresMs - 5_000)

		const requestBodies: Array<Record<string, unknown>> = []
		fetchMock.mockImplementation(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				if (String(input).includes('/api/coursebuilder/prices-formatted')) {
					requestBodies.push(JSON.parse(String(init?.body ?? '{}')))
					return {
						ok: true,
						json: async () =>
							Date.now() >= expiresMs
								? makeQuote(299)
								: makeQuote(149, expiresIso),
					}
				}
				return { ok: true, json: async () => ({}) }
			},
		)

		await act(async () => {
			root!.render(renderRealSurfaces(expiresIso))
			await flushMicrotasks()
		})

		const rail = container.querySelector('[data-test-rail]')!
		const inlineEnroll = container.querySelector('[data-test-inline-enroll]')!

		expect(rail.textContent).toContain('$149')
		expect(rail.textContent).toContain('Save 50%')
		expect(inlineEnroll.textContent).toContain('$149')
		expect(container.querySelector('[data-test-sale-copy]')?.textContent).toContain(
			'Save 50% today',
		)
		expect(requestBodies.length).toBe(2)

		// Advance past deadline: both real Pricing.Root instances remount and refetch.
		await act(async () => {
			vi.advanceTimersByTime(5_100)
			await flushMicrotasks()
		})

		expect(rail.textContent).toContain('$299')
		expect(rail.textContent).not.toContain('$149')
		expect(rail.textContent).not.toContain('Save 50%')
		expect(inlineEnroll.textContent).toContain('$299')
		expect(inlineEnroll.textContent).not.toContain('$149')
		expect(container.querySelector('[data-test-sale-copy]')?.textContent).toContain(
			'Regular price',
		)
		expect(
			container.querySelector('[data-test-sale-copy]')?.textContent,
		).not.toContain('Save 50% today')

		// Post-expiry requests must not carry the expired coupon id.
		expect(requestBodies.length).toBe(4)
		for (const postBody of requestBodies.slice(2)) {
			expect(postBody.couponId ?? null).toBeNull()
		}
	})

	it('shows no sale price after a failed post-expiry fetch, then recovers to $299 on visibilitychange or focus', async () => {
		const expiresIso = '2026-12-22T07:59:59.000Z'
		const expiresMs = Date.parse(expiresIso)
		vi.setSystemTime(expiresMs - 5_000)

		let failPostExpiry = true
		fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
			if (String(input).includes('/api/coursebuilder/prices-formatted')) {
				if (Date.now() >= expiresMs && failPostExpiry) {
					return { ok: false, status: 503, json: async () => null }
				}
				return {
					ok: true,
					json: async () =>
						Date.now() >= expiresMs
							? makeQuote(299)
							: makeQuote(149, expiresIso),
				}
			}
			return { ok: true, json: async () => ({}) }
		})

		await act(async () => {
			root!.render(renderRealSurfaces(expiresIso))
			await flushMicrotasks()
		})

		const rail = container.querySelector('[data-test-rail]')!
		const inlineEnroll = container.querySelector('[data-test-inline-enroll]')!
		expect(rail.textContent).toContain('$149')
		expect(inlineEnroll.textContent).toContain('$149')

		// Cross deadline while network fails: neither surface may keep $149.
		await act(async () => {
			vi.advanceTimersByTime(5_100)
			await flushMicrotasks()
		})

		expect(rail.textContent).not.toContain('$149')
		expect(rail.textContent).toContain('Price unavailable')
		expect(inlineEnroll.textContent).not.toContain('$149')
		expect(
			(inlineEnroll.querySelector('button') as HTMLButtonElement)?.disabled,
		).toBe(true)

		// Network recovers and reader returns to the tab via window focus.
		failPostExpiry = false
		await act(async () => {
			window.dispatchEvent(new Event('focus'))
			await flushMicrotasks()
		})

		expect(rail.textContent).toContain('$299')
		expect(rail.textContent).not.toContain('$149')
		expect(inlineEnroll.textContent).toContain('$299')
		expect(inlineEnroll.textContent).not.toContain('$149')
		expect(
			(inlineEnroll.querySelector('button') as HTMLButtonElement)?.disabled,
		).toBe(false)
	})

	it('flips both real surfaces and personalized CohortLivePricingRail when a tab hidden across the deadline becomes visible', async () => {
		const expiresIso = '2026-12-22T07:59:59.000Z'
		const expiresMs = Date.parse(expiresIso)
		vi.setSystemTime(expiresMs - 10_000)

		fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
			if (String(input).includes('/api/coursebuilder/prices-formatted')) {
				return {
					ok: true,
					json: async () =>
						Date.now() >= expiresMs
							? makeQuote(299)
							: makeQuote(149, expiresIso),
				}
			}
			return { ok: true, json: async () => ({}) }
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

		const livePricingLoader = Promise.resolve({
			formattedPrice: makeQuote(149, expiresIso) as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		try {
			await act(async () => {
				root!.render(
					<>
						{renderRealSurfaces(expiresIso)}
						<React.Suspense fallback={null}>
							{makeProviders({
								children: (
									<section data-test-live-rail="">
										<CohortLivePricingRail
											cohort={COHORT}
											product={PRODUCT}
											products={[PRODUCT]}
											pricingDataLoader={livePricingLoader}
											quantityAvailable={-1}
											totalQuantity={-1}
											purchaseCount={0}
											availableBonuses={[]}
											workshops={[]}
											lessonCount={0}
											country="US"
											allowPurchase
											isOnWaitlist={false}
											knownIdentity={false}
											enrollmentOpenDateString={null}
											defaultCouponExpiresIso={expiresIso}
										/>
									</section>
								),
							})}
						</React.Suspense>
					</>,
				)
				await flushMicrotasks()
			})

			const rail = container.querySelector('[data-test-rail]')!
			const inlineEnroll = container.querySelector('[data-test-inline-enroll]')!
			const liveRail = container.querySelector('[data-test-live-rail]')!

			expect(rail.textContent).toContain('$149')
			expect(inlineEnroll.textContent).toContain('$149')
			expect(liveRail.textContent).toContain('$149')

			// Hide tab and jump wall clock past deadline WITHOUT running timers.
			visibilityState = 'hidden'
			await act(async () => {
				document.dispatchEvent(new Event('visibilitychange'))
				vi.setSystemTime(expiresMs + 60_000)
				await flushMicrotasks()
			})
			expect(rail.textContent).toContain('$149')

			// Tab becomes visible again: all real surfaces flip immediately to $299.
			visibilityState = 'visible'
			await act(async () => {
				document.dispatchEvent(new Event('visibilitychange'))
				await flushMicrotasks()
			})

			expect(rail.textContent).toContain('$299')
			expect(rail.textContent).not.toContain('$149')
			expect(inlineEnroll.textContent).toContain('$299')
			expect(inlineEnroll.textContent).not.toContain('$149')
			expect(liveRail.textContent).toContain('$299')
			expect(liveRail.textContent).not.toContain('$149')
			expect(
				container.querySelector('[data-test-sale-copy]')?.textContent,
			).toContain('Regular price')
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

	it('preserves active ?code pricing across a timed default coupon deadline on personalized route components and hides default sale copy/timers', async () => {
		const defaultCouponExpiresIso = '2026-12-22T07:59:59.000Z'
		const expiresMs = Date.parse(defaultCouponExpiresIso)
		vi.setSystemTime(expiresMs - 5_000)

		const couponFromCode = {
			id: 'coupon-code-199',
			code: 'PARTNER100',
			isValid: true,
			isRedeemable: false,
			isExpired: false,
			isUsedUp: false,
			percentageDiscount: 0.33,
			merchantCoupon: { id: 'mc-code-199' },
		} as any
		const couponIdFromCoupon = 'coupon-code-199'
		const defaultCoupon = {
			id: 'coupon-sale-149',
			merchantCouponId: 'mc-sale-149',
			expires: new Date(defaultCouponExpiresIso),
		}
		// Mirrors cohort-page-view.tsx:276-281: explicit ?code disables default-coupon expiry remounts.
		const activeDefaultCouponExpiresIso: string | null = null

		const requestBodies: Array<Record<string, unknown>> = []
		fetchMock.mockImplementation(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				if (String(input).includes('/api/coursebuilder/prices-formatted')) {
					const body = JSON.parse(String(init?.body ?? '{}')) as Record<
						string,
						unknown
					>
					requestBodies.push(body)
					return {
						ok: true,
						json: async () =>
							body.couponId === couponIdFromCoupon
								? makeCodeQuote(199)
								: Date.now() >= expiresMs
									? makeQuote(299)
									: makeQuote(149, defaultCouponExpiresIso),
					}
				}
				return { ok: true, json: async () => ({}) }
			},
		)

		// Production server loader path: resolvePricingLoaderCoupon (cohorts-query.ts)
		// + formatPricesForProduct (@coursebuilder/commerce) with only adapter reads mocked.
		const merchantCoupons: Record<string, any> = {
			'mc-code-199': {
				id: 'mc-code-199',
				identifier: 'stripe-code-199',
				status: 1,
				merchantAccountId: 'acct-1',
				type: 'special',
				amountDiscount: 10000,
				percentageDiscount: 0,
			},
			'mc-sale-149': {
				id: 'mc-sale-149',
				identifier: 'stripe-sale-149',
				status: 1,
				merchantAccountId: 'acct-1',
				type: 'special',
				amountDiscount: 15000,
				percentageDiscount: 0,
			},
		}
		const couponsById: Record<string, any> = {
			'coupon-code-199': {
				id: 'coupon-code-199',
				merchantCouponId: 'mc-code-199',
				merchantCoupon: merchantCoupons['mc-code-199'],
				restrictedToProductId: PRODUCT.id,
				maxUses: -1,
				usedCount: 0,
				expires: null,
			},
			'coupon-sale-149': {
				id: 'coupon-sale-149',
				merchantCouponId: 'mc-sale-149',
				merchantCoupon: merchantCoupons['mc-sale-149'],
				restrictedToProductId: PRODUCT.id,
				maxUses: -1,
				usedCount: 0,
				expires: new Date(defaultCouponExpiresIso),
			},
		}
		const loaderCoupon = await resolvePricingLoaderCoupon({
			couponIdFromCoupon,
			couponFromCode,
			defaultCoupon,
			lookupCouponById: async (id) => couponsById[id] ?? null,
		})
		const adapterStub = {
			getProduct: async () => PRODUCT,
			getPriceForProduct: async () => ({
				id: 'price-1',
				productId: PRODUCT.id,
				unitAmount: 299,
				status: 1,
			}),
			getCoupon: async (id: string) => couponsById[id] ?? null,
			getMerchantCoupon: async (id: string) => merchantCoupons[id] ?? null,
			getDefaultCoupon: async () => ({
				defaultCoupon: couponsById['coupon-sale-149'],
				defaultMerchantCoupon: merchantCoupons['mc-sale-149'],
			}),
			getPurchasesForUser: async () => [],
			getMerchantCouponsForTypeAndPercent: async () => [],
			getEntitlementTypeByName: async () => null,
			getEntitlementsForUser: async () => [],
			availableUpgradesForProduct: async () => [],
		} as any
		const pricingDataLoader = formatPricesForProduct({
			productId: PRODUCT.id,
			merchantCouponId: loaderCoupon.merchantCouponId,
			usedCouponId: loaderCoupon.usedCouponId,
			autoApplyPPP: false,
			ctx: adapterStub,
		}).then((formattedPrice) => ({
			formattedPrice,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		}))

		const personalizedProps = {
			cohort: COHORT,
			product: PRODUCT,
			products: [PRODUCT],
			pricingDataLoader,
			quantityAvailable: -1,
			totalQuantity: -1,
			purchaseCount: 0,
			availableBonuses: [],
			country: 'US',
			allowPurchase: true,
			couponFromCode,
			couponIdFromCoupon,
			hasPurchasedCurrentProduct: false,
			existingPurchase: null,
			userId: undefined,
			organizationId: null,
		}

		await act(async () => {
			root!.render(
				<React.Suspense fallback={null}>
					{makeProviders({
						children: (
							<div>
								<div data-test-has-discount="">
									<CohortStaticHasDiscount
										hasDiscount
										expiresIso={defaultCouponExpiresIso}
										fallback={<span>Regular price</span>}
									>
										<span>Save 50% today</span>
									</CohortStaticHasDiscount>
								</div>
								<div data-test-discount-deadline="">
									<CohortStaticDiscountDeadline
										format="short"
										expiresIso={defaultCouponExpiresIso}
									/>
								</div>
								<div data-test-discount-countdown="">
									<CohortStaticDiscountCountdown
										expiresIso={defaultCouponExpiresIso}
									/>
								</div>
								<div data-test-pricing-inline="">
									<PricingInline
										type="discounted"
										pricingDataLoader={pricingDataLoader}
									/>
								</div>
								<section data-test-live-rail="">
									<CohortLivePricingRail
										{...personalizedProps}
										workshops={[]}
										lessonCount={0}
										isOnWaitlist={false}
										knownIdentity={false}
										enrollmentOpenDateString={null}
										defaultCouponExpiresIso={activeDefaultCouponExpiresIso}
									/>
								</section>
								<section data-test-personalized-enroll="">
									<CohortEnrollPricingButton
										defaultCouponExpiresIso={activeDefaultCouponExpiresIso}
										pricingProps={{
											...personalizedProps,
											label: 'Reserve Your Spot',
										}}
									/>
								</section>
							</div>
						),
					})}
				</React.Suspense>,
			)
			await flushMicrotasks()
		})

		const liveRail = container.querySelector('[data-test-live-rail]')!
		const inlineEnroll = container.querySelector(
			'[data-test-personalized-enroll]',
		)!
		const pricingInline = container.querySelector('[data-test-pricing-inline]')!
		const hasDiscount = container.querySelector('[data-test-has-discount]')!
		const discountDeadline = container.querySelector(
			'[data-test-discount-deadline]',
		)!
		const discountCountdown = container.querySelector(
			'[data-test-discount-countdown]',
		)!

		// Before default-coupon deadline:
		expect(requestBodies.length).toBe(2)
		// Buy box (CohortLivePricingRail -> PricingWidget) forwards couponIdFromCoupon as couponId.
		expect(requestBodies[0]?.couponId).toBe(couponIdFromCoupon)
		expect(liveRail.textContent).toContain('$199')
		expect(liveRail.textContent).toContain('Save 33%')
		expect(liveRail.querySelector('form')?.getAttribute('action')).toContain(
			'usedCouponId=coupon-code-199',
		)
		// Inline Enroll (CohortEnrollPricingButton) forwards the ?code coupon id to Pricing.Root.
		expect(requestBodies[1]?.couponId).toBe(couponIdFromCoupon)
		expect(inlineEnroll.querySelector('.tabular-nums')?.textContent).toBe('$199')
		expect(inlineEnroll.textContent).not.toContain('$149')
		expect(inlineEnroll.querySelector('form')?.getAttribute('action')).toContain(
			'usedCouponId=coupon-code-199',
		)

		expect(pricingInline.textContent).toBe('$199')
		expect(hasDiscount.textContent).toContain('Save 50% today')
		expect(discountDeadline.textContent?.trim()).not.toBe('')
		expect(discountCountdown.textContent?.trim()).not.toBe('')

		// Cross the default coupon's deadline:
		await act(async () => {
			vi.advanceTimersByTime(5_100)
			await flushMicrotasks()
		})

		// Neither buy box nor inline Enroll remounted, stripped coupon props, or refetched.
		expect(requestBodies.length).toBe(2)
		expect(liveRail.textContent).toContain('$199')
		expect(liveRail.textContent).toContain('Save 33%')
		expect(liveRail.textContent).not.toContain('$149')
		expect(liveRail.querySelector('form')?.getAttribute('action')).toContain(
			'usedCouponId=coupon-code-199',
		)
		expect(inlineEnroll.querySelector('.tabular-nums')?.textContent).toBe('$199')
		expect(inlineEnroll.querySelector('.tabular-nums')?.textContent).not.toBe(
			'$299',
		)
		expect(inlineEnroll.textContent).not.toContain('$149')
		expect(inlineEnroll.querySelector('form')?.getAttribute('action')).toContain(
			'usedCouponId=coupon-code-199',
		)

		// PricingInline still displays the ?code price.
		expect(pricingInline.textContent).toBe('$199')

		// Default coupon's deadline and countdown disappear.
		expect(discountDeadline.textContent).toBe('')
		expect(discountCountdown.textContent).toBe('')

		// Current behavior on HasDiscount: wired to defaultCouponExpiresIso (site-wide sale),
		// so it hides children and renders fallback at the default deadline even while ?code is active.
		expect(hasDiscount.textContent).toContain('Regular price')
		expect(hasDiscount.textContent).not.toContain('Save 50% today')
	})

	it('flips personalized CohortLivePricingRail and inline CohortEnrollPricingButton from $149 to $299 at the default deadline when no ?code coupon is active', async () => {
		const defaultCouponExpiresIso = '2026-12-22T07:59:59.000Z'
		const expiresMs = Date.parse(defaultCouponExpiresIso)
		vi.setSystemTime(expiresMs - 5_000)

		const requestBodies: Array<Record<string, unknown>> = []
		fetchMock.mockImplementation(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				if (String(input).includes('/api/coursebuilder/prices-formatted')) {
					requestBodies.push(JSON.parse(String(init?.body ?? '{}')))
					return {
						ok: true,
						json: async () =>
							Date.now() >= expiresMs
								? makeQuote(299)
								: makeQuote(149, defaultCouponExpiresIso),
					}
				}
				if (String(input).includes('/api/coursebuilder/purchases')) {
					return { ok: true, json: async () => [] }
				}
				return { ok: true, json: async () => ({}) }
			},
		)

		const pricingDataLoader = Promise.resolve({
			formattedPrice: makeQuote(149, defaultCouponExpiresIso) as any,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})

		const personalizedDefaultProps = {
			cohort: COHORT,
			product: PRODUCT,
			products: [PRODUCT],
			pricingDataLoader,
			quantityAvailable: -1,
			totalQuantity: -1,
			purchaseCount: 0,
			availableBonuses: [],
			country: 'US',
			allowPurchase: true,
			hasPurchasedCurrentProduct: false,
			existingPurchase: null,
			userId: 'user-signed-in',
			organizationId: null,
		}

		await act(async () => {
			root!.render(
				<React.Suspense fallback={null}>
					{makeProviders({
						children: (
							<div>
								<div data-test-has-discount="">
									<CohortStaticHasDiscount
										hasDiscount
										expiresIso={defaultCouponExpiresIso}
										fallback={<span>Regular price</span>}
									>
										<span>Save 50% today</span>
									</CohortStaticHasDiscount>
								</div>
								<div data-test-discount-deadline="">
									<CohortStaticDiscountDeadline
										format="short"
										expiresIso={defaultCouponExpiresIso}
									/>
								</div>
								<div data-test-discount-countdown="">
									<CohortStaticDiscountCountdown
										expiresIso={defaultCouponExpiresIso}
									/>
								</div>
								<section data-test-live-rail="">
									<CohortLivePricingRail
										{...personalizedDefaultProps}
										workshops={[]}
										lessonCount={0}
										isOnWaitlist={false}
										knownIdentity
										enrollmentOpenDateString={null}
										defaultCouponExpiresIso={defaultCouponExpiresIso}
									/>
								</section>
								<section data-test-personalized-enroll="">
									<CohortEnrollPricingButton
										defaultCouponExpiresIso={defaultCouponExpiresIso}
										pricingProps={{
											...personalizedDefaultProps,
											label: 'Reserve Your Spot',
										}}
									/>
								</section>
							</div>
						),
					})}
				</React.Suspense>,
			)
			await flushMicrotasks()
		})

		const liveRail = container.querySelector('[data-test-live-rail]')!
		const inlineEnroll = container.querySelector(
			'[data-test-personalized-enroll]',
		)!
		const hasDiscount = container.querySelector('[data-test-has-discount]')!
		const discountDeadline = container.querySelector(
			'[data-test-discount-deadline]',
		)!
		const discountCountdown = container.querySelector(
			'[data-test-discount-countdown]',
		)!

		expect(requestBodies.length).toBe(2)
		expect(liveRail.textContent).toContain('$149')
		expect(liveRail.textContent).toContain('Save 50%')
		expect(inlineEnroll.querySelector('.tabular-nums')?.textContent).toBe('$149')
		expect(inlineEnroll.querySelector('form')?.getAttribute('action')).toContain(
			'usedCouponId=coupon-sale-149',
		)
		expect(hasDiscount.textContent).toContain('Save 50% today')
		expect(discountDeadline.textContent?.trim()).not.toBe('')
		expect(discountCountdown.textContent?.trim()).not.toBe('')

		// Advance past default coupon expiry: both personalized surfaces remount and flip $149 -> $299.
		await act(async () => {
			vi.advanceTimersByTime(5_100)
			await flushMicrotasks()
		})

		expect(requestBodies.length).toBe(4)
		for (const postBody of requestBodies.slice(2)) {
			expect(postBody.couponId ?? null).toBeNull()
		}
		expect(liveRail.textContent).toContain('$299')
		expect(liveRail.textContent).not.toContain('$149')
		expect(liveRail.textContent).not.toContain('Save 50%')
		expect(inlineEnroll.querySelector('.tabular-nums')?.textContent).toBe('$299')
		expect(inlineEnroll.textContent).not.toContain('$149')
		expect(
			inlineEnroll.querySelector('form')?.getAttribute('action'),
		).not.toContain('usedCouponId=coupon-sale-149')
		expect(discountDeadline.textContent).toBe('')
		expect(discountCountdown.textContent).toBe('')
		expect(hasDiscount.textContent).toContain('Regular price')
		expect(hasDiscount.textContent).not.toContain('Save 50% today')
	})

	it('flips buy box, inline Enroll, and PricingInline from $149 to $299 across the deadline when couponIdFromCoupon is rejected (expired) and a timed default sale is active', async () => {
		const defaultCouponExpiresIso = '2026-12-22T07:59:59.000Z'
		const expiresMs = Date.parse(defaultCouponExpiresIso)
		vi.setSystemTime(expiresMs - 5_000)

		const rejectedCouponId = 'coupon-expired-comp'
		const defaultCoupon = {
			id: 'coupon-sale-149',
			merchantCouponId: 'mc-sale-149',
			expires: new Date(defaultCouponExpiresIso),
		}

		const requestBodies: Array<Record<string, unknown>> = []
		fetchMock.mockImplementation(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				if (String(input).includes('/api/coursebuilder/prices-formatted')) {
					const body = JSON.parse(String(init?.body ?? '{}')) as Record<
						string,
						unknown
					>
					requestBodies.push(body)
					return {
						ok: true,
						json: async () =>
							Date.now() >= expiresMs
								? makeQuote(299)
								: makeQuote(149, defaultCouponExpiresIso),
					}
				}
				return { ok: true, json: async () => ({}) }
			},
		)

		// Production server loader + view gate path: expired couponIdFromCoupon is
		// rejected -> resolves source 'default' -> arms expiry islands and clears
		// explicit coupon props so clients never send the rejected coupon id.
		const merchantCoupons: Record<string, any> = {
			'mc-expired-comp': {
				id: 'mc-expired-comp',
				identifier: 'stripe-expired-comp',
				status: 1,
				merchantAccountId: 'acct-1',
				type: 'special',
				amountDiscount: 29900,
				percentageDiscount: 0,
			},
			'mc-sale-149': {
				id: 'mc-sale-149',
				identifier: 'stripe-sale-149',
				status: 1,
				merchantAccountId: 'acct-1',
				type: 'special',
				amountDiscount: 15000,
				percentageDiscount: 0,
			},
		}
		const couponsById: Record<string, any> = {
			[rejectedCouponId]: {
				id: rejectedCouponId,
				merchantCouponId: 'mc-expired-comp',
				merchantCoupon: merchantCoupons['mc-expired-comp'],
				restrictedToProductId: PRODUCT.id,
				maxUses: -1,
				usedCount: 0,
				expires: new Date('2026-12-01T00:00:00.000Z'),
			},
			'coupon-sale-149': {
				id: 'coupon-sale-149',
				merchantCouponId: 'mc-sale-149',
				merchantCoupon: merchantCoupons['mc-sale-149'],
				restrictedToProductId: PRODUCT.id,
				maxUses: -1,
				usedCount: 0,
				expires: new Date(defaultCouponExpiresIso),
			},
		}
		const resolvedLoaderCoupon = await resolvePricingLoaderCoupon({
			couponIdFromCoupon: rejectedCouponId,
			defaultCoupon,
			lookupCouponById: async (id) => couponsById[id] ?? null,
		})
		expect(resolvedLoaderCoupon).toEqual({
			merchantCouponId: 'mc-sale-149',
			usedCouponId: 'coupon-sale-149',
			source: 'default',
		})

		const {
			activeDefaultCouponExpiresIso,
			clientCouponId,
			clearExplicitCouponProps,
		} = resolveCohortViewCouponGate({
			resolvedLoaderCoupon,
			defaultCouponExpiresIso,
		})
		expect(activeDefaultCouponExpiresIso).toBe(defaultCouponExpiresIso)
		expect(clientCouponId).toBeUndefined()
		expect(clearExplicitCouponProps).toBe(true)

		const adapterStub = {
			getProduct: async () => PRODUCT,
			getPriceForProduct: async () => ({
				id: 'price-1',
				productId: PRODUCT.id,
				unitAmount: 299,
				status: 1,
			}),
			getCoupon: async (id: string) => couponsById[id] ?? null,
			getMerchantCoupon: async (id: string) => merchantCoupons[id] ?? null,
			getDefaultCoupon: async () => ({
				defaultCoupon: couponsById['coupon-sale-149'],
				defaultMerchantCoupon: merchantCoupons['mc-sale-149'],
			}),
			getPurchasesForUser: async () => [],
			getMerchantCouponsForTypeAndPercent: async () => [],
			getEntitlementTypeByName: async () => null,
			getEntitlementsForUser: async () => [],
			availableUpgradesForProduct: async () => [],
		} as any
		const pricingDataLoader = formatPricesForProduct({
			productId: PRODUCT.id,
			merchantCouponId: resolvedLoaderCoupon.merchantCouponId,
			usedCouponId: resolvedLoaderCoupon.usedCouponId,
			autoApplyPPP: false,
			ctx: adapterStub,
		}).then((formattedPrice) => ({
			formattedPrice,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		}))

		const rawClientProps = {
			cohort: COHORT,
			product: PRODUCT,
			products: [PRODUCT],
			pricingDataLoader,
			quantityAvailable: -1,
			totalQuantity: -1,
			purchaseCount: 0,
			availableBonuses: [],
			country: 'US',
			allowPurchase: true,
			couponIdFromCoupon: rejectedCouponId,
			hasPurchasedCurrentProduct: false,
			existingPurchase: null,
			userId: undefined,
			organizationId: null,
		}
		const pricingClientProps = clearExplicitCouponProps
			? {
					...rawClientProps,
					couponIdFromCoupon: undefined,
					couponFromCode: undefined,
				}
			: {
					...rawClientProps,
					couponIdFromCoupon:
						clientCouponId ?? rawClientProps.couponIdFromCoupon,
				}

		await act(async () => {
			root!.render(
				<React.Suspense fallback={null}>
					{makeProviders({
						children: (
							<div>
								<div data-test-has-discount="">
									<CohortStaticHasDiscount
										hasDiscount
										expiresIso={defaultCouponExpiresIso}
										fallback={<span>Regular price</span>}
									>
										<span>Save 50% today</span>
									</CohortStaticHasDiscount>
								</div>
								<div data-test-discount-deadline="">
									<CohortStaticDiscountDeadline
										format="short"
										expiresIso={defaultCouponExpiresIso}
									/>
								</div>
								<div data-test-discount-countdown="">
									<CohortStaticDiscountCountdown
										expiresIso={defaultCouponExpiresIso}
									/>
								</div>
								<div data-test-pricing-inline="">
									{activeDefaultCouponExpiresIso ? (
										<CohortStaticPricingInline
											type="discounted"
											productId={PRODUCT.id}
											pricingDataLoader={pricingDataLoader}
											defaultCouponExpiresIso={activeDefaultCouponExpiresIso}
										/>
									) : (
										<PricingInline
											type="discounted"
											pricingDataLoader={pricingDataLoader}
										/>
									)}
								</div>
								<section data-test-live-rail="">
									<CohortLivePricingRail
										{...pricingClientProps}
										workshops={[]}
										lessonCount={0}
										isOnWaitlist={false}
										knownIdentity={false}
										enrollmentOpenDateString={null}
										defaultCouponExpiresIso={activeDefaultCouponExpiresIso}
									/>
								</section>
								<section data-test-personalized-enroll="">
									<CohortEnrollPricingButton
										defaultCouponExpiresIso={activeDefaultCouponExpiresIso}
										pricingProps={{
											...pricingClientProps,
											label: 'Reserve Your Spot',
										}}
									/>
								</section>
							</div>
						),
					})}
				</React.Suspense>,
			)
			await flushMicrotasks()
		})

		const liveRail = container.querySelector('[data-test-live-rail]')!
		const inlineEnroll = container.querySelector(
			'[data-test-personalized-enroll]',
		)!
		const pricingInline = container.querySelector('[data-test-pricing-inline]')!
		const hasDiscount = container.querySelector('[data-test-has-discount]')!
		const discountDeadline = container.querySelector(
			'[data-test-discount-deadline]',
		)!
		const discountCountdown = container.querySelector(
			'[data-test-discount-countdown]',
		)!

		// Before deadline: $149 on all three surfaces, countdown and deadline visible,
		// and no request carries the rejected coupon id.
		expect(liveRail.textContent).toContain('$149')
		expect(liveRail.textContent).toContain('Save 50%')
		expect(inlineEnroll.querySelector('.tabular-nums')?.textContent).toBe('$149')
		expect(pricingInline.textContent).toBe('$149')
		expect(hasDiscount.textContent).toContain('Save 50% today')
		expect(discountDeadline.textContent?.trim()).not.toBe('')
		expect(discountCountdown.textContent?.trim()).not.toBe('')
		expect(requestBodies.length).toBeGreaterThanOrEqual(2)
		for (const body of requestBodies) {
			expect(body.couponId ?? null).toBeNull()
			expect(body.couponId).not.toBe(rejectedCouponId)
		}

		// Cross the default coupon deadline: all three surfaces flip to $299,
		// countdown/deadline hide, and still no request carries the rejected coupon id.
		await act(async () => {
			vi.advanceTimersByTime(5_100)
			await flushMicrotasks()
		})

		expect(liveRail.textContent).toContain('$299')
		expect(liveRail.textContent).not.toContain('$149')
		expect(liveRail.textContent).not.toContain('Save 50%')
		expect(inlineEnroll.querySelector('.tabular-nums')?.textContent).toBe('$299')
		expect(inlineEnroll.textContent).not.toContain('$149')
		expect(pricingInline.textContent).toBe('$299')
		expect(discountDeadline.textContent).toBe('')
		expect(discountCountdown.textContent).toBe('')
		expect(hasDiscount.textContent).toContain('Regular price')
		expect(hasDiscount.textContent).not.toContain('Save 50% today')
		for (const body of requestBodies) {
			expect(body.couponId ?? null).toBeNull()
			expect(body.couponId).not.toBe(rejectedCouponId)
		}
	})
})
