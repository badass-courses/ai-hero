'use client'

import * as React from 'react'
import { WaitlistForm } from '@/components/cohort-waitlist-form'
import { CheckoutSurveyBuyButton } from '@/components/commerce/checkout-survey-buy-button'
import { TYPE } from '@/components/landing/type'
import { DiscountCountdown } from '@/components/pricing/discount-countdown'
import { DiscountDeadline } from '@/components/pricing/discount-deadline'
import type { PricingData } from '@/components/pricing/pricing-inline'
import { useCtaGate } from '@/hooks/use-cta-gate'
import type { Cohort, CohortPageProps } from '@/lib/cohort'
import { formatOpensIn } from '@/lib/cohort-opening'
import { isOnCohortWaitlist } from '@/lib/cta-gating'
import { resolveCouponIdForPricing } from '@/lib/pricing-decisions'
import { CheckCircle } from 'lucide-react'

import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'
import type { FormattedPrice } from '@coursebuilder/commerce/types'

import {
	cohortCallsToAction,
	cohortEnrollmentPhase,
	type CohortEnrollmentPhase,
} from './cohort-coming-soon'
import { CohortEnrollPrice } from './cohort-enroll-price'
import { PricingErrorRetryOnReturn } from './cohort-pricing-retry'
import { CohortPricingWidgetContainer } from './cohort-pricing-widget-container'
import { CohortSidebar } from './cohort-sidebar'

// setTimeout clamps delays above 2^31 - 1 ms (~24.8 days); chunk and re-arm.
const MAX_TIMEOUT_MS = 2_147_483_647
const LIVE_PRICE_CACHE_TTL_MS = 15_000

/**
 * Schedules `onReach` once `Date.now() >= targetMs`, chunking through
 * `MAX_TIMEOUT_MS` so long-lived tabs opened more than 24.8 days before a
 * boundary still fire on time, and re-checking immediately on `visibilitychange`
 * (to visible) and window `focus` so background-throttled timers never delay a
 * past-deadline flip when a reader returns to the tab.
 */
function scheduleAtOrAfter(targetMs: number, onReach: () => void): () => void {
	if (targetMs - Date.now() <= 0) {
		onReach()
		return () => {}
	}

	let timer: ReturnType<typeof setTimeout> | undefined
	let cancelled = false

	const cleanup = () => {
		cancelled = true
		if (timer !== undefined) {
			clearTimeout(timer)
			timer = undefined
		}
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', onTabReturn)
		}
		if (typeof window !== 'undefined') {
			window.removeEventListener('focus', onTabReturn)
		}
	}

	const arm = () => {
		if (cancelled) return
		if (timer !== undefined) {
			clearTimeout(timer)
			timer = undefined
		}
		const remaining = targetMs - Date.now()
		if (remaining <= 0) {
			cleanup()
			onReach()
			return
		}
		timer = setTimeout(arm, Math.max(1, Math.min(remaining, MAX_TIMEOUT_MS)))
	}

	const onTabReturn = () => {
		if (
			typeof document !== 'undefined' &&
			document.visibilityState === 'hidden'
		) {
			return
		}
		arm()
	}

	if (typeof document !== 'undefined') {
		document.addEventListener('visibilitychange', onTabReturn)
	}
	if (typeof window !== 'undefined') {
		window.addEventListener('focus', onTabReturn)
	}

	arm()
	return cleanup
}

function nextEnrollmentTargetMs(
	phase: CohortEnrollmentPhase,
	openEnrollment: string | null | undefined,
	closeEnrollment: string | null | undefined,
	nowMs: number,
): number | null {
	if (phase === 'before-open' && openEnrollment) {
		const openMs = Date.parse(openEnrollment)
		// `now <= openMs` is still before-open, so transition at `openMs + 1`.
		if (Number.isFinite(openMs) && openMs >= nowMs) return openMs + 1
	}
	if (phase === 'open' && closeEnrollment) {
		const closeMs = Date.parse(closeEnrollment)
		// `now >= closeMs` is closed, so transition at `closeMs`.
		if (Number.isFinite(closeMs) && closeMs > nowMs) return closeMs
	}
	return null
}

/**
 * Keeps a static-shell cohort surface aligned with the live clock across
 * `openEnrollment` and `closeEnrollment`. Starts with the server-rendered
 * `initialPhase` (zero hydration mismatch), immediately corrects on mount if
 * cached HTML crossed a boundary, and re-arms across long delays.
 */
export function useLiveEnrollmentPhase({
	openEnrollment,
	closeEnrollment,
	initialPhase,
}: {
	openEnrollment?: string | null
	closeEnrollment?: string | null
	initialPhase: CohortEnrollmentPhase
}): CohortEnrollmentPhase {
	const [phase, setPhase] = React.useState<CohortEnrollmentPhase>(initialPhase)

	React.useEffect(() => {
		let cancelTimer: (() => void) | undefined

		const sync = () => {
			const now = new Date()
			const nextPhase = cohortEnrollmentPhase({
				now,
				openEnrollment,
				closeEnrollment,
			})
			setPhase(nextPhase)

			const targetMs = nextEnrollmentTargetMs(
				nextPhase,
				openEnrollment,
				closeEnrollment,
				now.getTime(),
			)
			if (targetMs !== null) {
				cancelTimer = scheduleAtOrAfter(targetMs, sync)
			}
		}

		sync()
		return () => {
			cancelTimer?.()
		}
	}, [openEnrollment, closeEnrollment])

	return phase
}

/**
 * Tracks whether a coupon deadline has passed against the live client clock.
 * Starts `false` on SSR/initial hydration (SSR already drops expired coupons
 * at render time), corrects immediately on mount if cached HTML outlived the
 * deadline, and flips at the exact expiry instant even on long-lived tabs.
 */
export function useCouponExpired(expiresIso: string | null | undefined): boolean {
	const [expired, setExpired] = React.useState(false)

	React.useEffect(() => {
		if (!expiresIso) {
			setExpired(false)
			return
		}
		const expiresMs = Date.parse(expiresIso)
		if (!Number.isFinite(expiresMs)) {
			setExpired(false)
			return
		}
		if (expiresMs <= Date.now()) {
			setExpired(true)
			return
		}
		setExpired(false)
		return scheduleAtOrAfter(expiresMs, () => setExpired(true))
	}, [expiresIso])

	return expired
}

/**
 * Renders the server-supplied relative "opens in..." string during SSR and
 * initial hydration, then refreshes against the live client clock after mount
 * so cached HTML crossing a formatting boundary never causes a hydration error.
 */
function useLiveOpenDateString({
	phase,
	openEnrollment,
	timezone,
	initialOpenDateString,
}: {
	phase: CohortEnrollmentPhase
	openEnrollment?: string | null
	timezone: string
	initialOpenDateString: string | null | undefined
}): string | null | undefined {
	const [openDateString, setOpenDateString] = React.useState(
		initialOpenDateString,
	)

	React.useEffect(() => {
		if (phase === 'before-open' && openEnrollment) {
			setOpenDateString(
				formatOpensIn(new Date(openEnrollment), timezone, new Date()),
			)
		} else {
			setOpenDateString(initialOpenDateString)
		}
	}, [phase, openEnrollment, timezone, initialOpenDateString])

	return openDateString
}

type LivePriceEntry = {
	fetchedAt: number
	promise: Promise<FormattedPrice | null>
}
const livePriceCache = new Map<string, LivePriceEntry>()

/** Test helper to isolate live-price fetches across test cases. */
export function resetLiveCohortPriceCacheForTests() {
	livePriceCache.clear()
}

function fetchLiveCohortPrice(
	productId: string,
	afterExpiry: boolean,
): Promise<FormattedPrice | null> {
	const cacheKey = `${productId}:${afterExpiry ? 'post' : 'pre'}`
	const now = Date.now()
	const existing = livePriceCache.get(cacheKey)
	if (existing && now - existing.fetchedAt < LIVE_PRICE_CACHE_TTL_MS) {
		return existing.promise
	}
	const promise = fetch('/api/coursebuilder/prices-formatted', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			productId,
			quantity: 1,
			autoApplyPPP: false,
		}),
	})
		.then(async (res) => {
			if (!res.ok) return null
			return ((await res.json()) as FormattedPrice | null) ?? null
		})
		.catch(() => null)
		.then((result) => {
			if (result === null && livePriceCache.get(cacheKey)?.promise === promise) {
				livePriceCache.delete(cacheKey)
			}
			return result
		})
	livePriceCache.set(cacheKey, { fetchedAt: now, promise })
	return promise
}

function useLiveCohortCta({
	openEnrollment,
	closeEnrollment,
	initialPhase,
	productState,
	hasActiveProduct,
	productName,
}: {
	openEnrollment?: string | null
	closeEnrollment?: string | null
	initialPhase: CohortEnrollmentPhase
	productState: string | undefined
	hasActiveProduct: boolean
	productName?: string
}) {
	const phase = useLiveEnrollmentPhase({
		openEnrollment,
		closeEnrollment,
		initialPhase,
	})
	const { subscriber } = useCtaGate()
	const isOnWaitlist = isOnCohortWaitlist(subscriber, productName)
	const knownIdentity = Boolean(subscriber?.hasIdentity)
	const cta = cohortCallsToAction({
		phase,
		productState,
		allowPurchase: undefined,
		hasCohortAccess: false,
		isOnWaitlist,
		hasActiveProduct,
		bypassSoldOut: false,
	})
	return { phase, isOnWaitlist, knownIdentity, ...cta }
}

/**
 * Static-shell wrapper around {@link CohortSidebar} that tracks live
 * enrollment open/close boundaries and returning waitlist state after
 * hydration, so the mobile CTA never stays stuck on an old cached window.
 */
export function CohortStaticSidebar({
	cohort,
	productName,
	productState,
	hasActiveProduct,
	openEnrollment,
	closeEnrollment,
	initialPhase,
	children,
}: {
	cohort: Cohort
	productName?: string
	productState: string | undefined
	hasActiveProduct: boolean
	openEnrollment?: string | null
	closeEnrollment?: string | null
	initialPhase: CohortEnrollmentPhase
	children: React.ReactNode
}) {
	const { mobileCta } = useLiveCohortCta({
		openEnrollment,
		closeEnrollment,
		initialPhase,
		productState,
		hasActiveProduct,
		productName,
	})

	return (
		<CohortSidebar cohort={cohort} mobileCta={mobileCta}>
			{children}
		</CohortSidebar>
	)
}

function stripExpiredPricingDataLoader(
	loader: Promise<PricingData>,
): Promise<PricingData> {
	return loader.then((data) => ({
		...data,
		formattedPrice: null,
	}))
}

export type CohortEnrollPricingProps = Omit<
	CohortPageProps,
	'product' | 'pricingDataLoader'
> & {
	product: NonNullable<CohortPageProps['product']>
	pricingDataLoader: Promise<PricingData>
	label?: React.ReactNode
}

/**
 * Shared inline `<Enroll>` button wrapped in `Pricing.Root`. When
 * `defaultCouponExpiresIso` is supplied and passes (either at the deadline or
 * on tab return), remounts `Pricing.Root` with coupon props and stale
 * `formattedPrice` stripped so `/api/coursebuilder/prices-formatted` is
 * refetched cleanly; retries on tab return if the post-expiry fetch fails.
 */
export function CohortEnrollPricingButton({
	pricingProps,
	defaultCouponExpiresIso,
}: {
	pricingProps: CohortEnrollPricingProps
	defaultCouponExpiresIso?: string | null
}) {
	const { label = 'Enroll Now', pricingDataLoader, ...rootProps } = pricingProps
	const hasValidCodeCoupon = Boolean(rootProps.couponFromCode?.isValid)
	const couponExpired = useCouponExpired(
		hasValidCodeCoupon ? null : defaultCouponExpiresIso,
	)
	const [retryEpoch, setRetryEpoch] = React.useState(0)
	const handleRetry = React.useCallback(
		() => setRetryEpoch((epoch) => epoch + 1),
		[],
	)
	const effectivePricingDataLoader = React.useMemo(
		() =>
			couponExpired
				? stripExpiredPricingDataLoader(pricingDataLoader)
				: pricingDataLoader,
		[couponExpired, pricingDataLoader],
	)
	const activeCouponId = couponExpired
		? undefined
		: resolveCouponIdForPricing({
				couponIdFromCoupon: rootProps.couponIdFromCoupon,
				couponFromCode: rootProps.couponFromCode,
			})

	return (
		<Pricing.Root
			key={couponExpired ? `post-expiry-${retryEpoch}` : 'pre-expiry'}
			{...rootProps}
			couponId={activeCouponId}
			{...(couponExpired
				? {
						couponFromCode: undefined,
						couponIdFromCoupon: undefined,
					}
				: {})}
			product={rootProps.product}
			country={rootProps.country}
			options={{
				withTitle: false,
				withImage: false,
			}}
			userId={rootProps.userId}
			pricingDataLoader={effectivePricingDataLoader}
			className="not-prose my-8 items-center justify-center"
		>
			<PricingErrorRetryOnReturn active={couponExpired} onRetry={handleRetry} />
			<Pricing.Product>
				<CheckoutSurveyBuyButton
					className="bg-primary text-primary-foreground hover:bg-primary/90 relative h-auto w-full cursor-pointer rounded-lg px-8 font-semibold sm:h-14 sm:w-auto md:px-16"
					trailing={<CohortEnrollPrice />}
				>
					<span className="relative z-10 sm:hidden">Enroll</span>
					<span className="relative z-10 hidden sm:inline">{label}</span>
					<div
						style={{
							backgroundSize: '200% 100%',
						}}
						className="animate-shine pointer-events-none absolute inset-0 rounded-[inherit] bg-[linear-gradient(120deg,rgba(255,255,255,0)40%,rgba(255,255,255,1)50%,rgba(255,255,255,0)60%)] opacity-10 dark:opacity-20"
					/>
				</CheckoutSurveyBuyButton>
			</Pricing.Product>
		</Pricing.Root>
	)
}

/**
 * Dynamic-route wrapper around {@link CohortPricingWidgetContainer} that keeps
 * all personalized server props intact pre-expiry and remounts with fresh
 * `/api/coursebuilder/prices-formatted` pricing once a default sale coupon
 * deadline passes (and retries on tab return if that fetch fails).
 */
export function CohortLivePricingRail({
	defaultCouponExpiresIso,
	pricingDataLoader,
	...props
}: React.ComponentProps<typeof CohortPricingWidgetContainer> & {
	defaultCouponExpiresIso?: string | null
}) {
	const couponExpired = useCouponExpired(
		props.couponFromCode?.isValid ? null : defaultCouponExpiresIso,
	)
	const [retryEpoch, setRetryEpoch] = React.useState(0)
	const handleRetry = React.useCallback(
		() => setRetryEpoch((epoch) => epoch + 1),
		[],
	)
	const effectivePricingDataLoader = React.useMemo(
		() =>
			couponExpired
				? stripExpiredPricingDataLoader(pricingDataLoader)
				: pricingDataLoader,
		[couponExpired, pricingDataLoader],
	)

	return (
		<CohortPricingWidgetContainer
			key={couponExpired ? `post-expiry-${retryEpoch}` : 'pre-expiry'}
			{...props}
			pricingDataLoader={effectivePricingDataLoader}
			{...(couponExpired
				? {
						couponFromCode: undefined,
						couponIdFromCoupon: undefined,
						onRetryAfterError: handleRetry,
					}
				: {})}
		/>
	)
}

/**
 * Static-shell wrapper around {@link CohortPricingWidgetContainer} that
 * resolves waitlist status and known reader identity on the client, updates
 * relative open text after mount, and remounts the pricing widget when a
 * default coupon deadline passes so `Pricing.Root` refetches fresh pricing
 * from `/api/coursebuilder/prices-formatted`.
 */
export function CohortStaticPricingRail({
	openEnrollment,
	closeEnrollment,
	initialPhase,
	timezone,
	enrollmentOpenDateString,
	defaultCouponExpiresIso,
	pricingDataLoader,
	...props
}: Omit<
	React.ComponentProps<typeof CohortPricingWidgetContainer>,
	'isOnWaitlist' | 'knownIdentity' | 'onRetryAfterError'
> & {
	openEnrollment?: string | null
	closeEnrollment?: string | null
	initialPhase: CohortEnrollmentPhase
	timezone: string
	defaultCouponExpiresIso?: string | null
}) {
	const phase = useLiveEnrollmentPhase({
		openEnrollment,
		closeEnrollment,
		initialPhase,
	})
	const couponExpired = useCouponExpired(defaultCouponExpiresIso)
	const [retryEpoch, setRetryEpoch] = React.useState(0)
	const handleRetry = React.useCallback(
		() => setRetryEpoch((epoch) => epoch + 1),
		[],
	)
	const effectivePricingDataLoader = React.useMemo(
		() =>
			couponExpired
				? stripExpiredPricingDataLoader(pricingDataLoader)
				: pricingDataLoader,
		[couponExpired, pricingDataLoader],
	)
	const { subscriber } = useCtaGate()
	const productName = props.product?.name ?? props.products?.[0]?.name
	const isOnWaitlist = isOnCohortWaitlist(subscriber, productName)
	const knownIdentity = Boolean(subscriber?.hasIdentity)
	const liveOpenDateString = useLiveOpenDateString({
		phase,
		openEnrollment,
		timezone,
		initialOpenDateString: enrollmentOpenDateString,
	})

	return (
		<CohortPricingWidgetContainer
			key={couponExpired ? `post-expiry-${retryEpoch}` : 'pre-expiry'}
			{...props}
			pricingDataLoader={effectivePricingDataLoader}
			{...(couponExpired
				? {
						couponFromCode: undefined,
						couponIdFromCoupon: undefined,
						onRetryAfterError: handleRetry,
					}
				: {})}
			enrollmentOpenDateString={liveOpenDateString}
			isOnWaitlist={isOnWaitlist}
			knownIdentity={knownIdentity}
		/>
	)
}

/**
 * Static-shell wrapper for the coming-soon waitlist rail panel.
 */
export function CohortStaticComingSoonWaitlist({
	productName,
}: {
	productName: string
}) {
	const { subscriber } = useCtaGate()
	const isOnWaitlist = isOnCohortWaitlist(subscriber, productName)
	const knownIdentity = Boolean(subscriber?.hasIdentity)

	return (
		<div className="p-5">
			{isOnWaitlist ? (
				<p className="inline-flex items-center text-center text-lg font-medium">
					<CheckCircle className="text-primary mr-2 size-5" />
					You are on the waitlist
				</p>
			) : (
				<WaitlistForm
					actionLabel="Join Waitlist"
					productName={productName}
					surface="cohort-page"
					knownIdentity={knownIdentity}
				/>
			)}
		</div>
	)
}

/**
 * Static-shell wrapper for inline `<Enroll>` MDX blocks: switches live between
 * the enroll buy button and the waitlist form/confirmation when enrollment
 * opens or closes.
 */
export function CohortStaticEnroll({
	productName,
	productState,
	hasActiveProduct,
	openEnrollment,
	closeEnrollment,
	timezone,
	initialPhase,
	initialOpenDateString,
	defaultCouponExpiresIso,
	enrollPricingProps,
	enrollButton,
}: {
	productName: string
	productState: string | undefined
	hasActiveProduct: boolean
	openEnrollment?: string | null
	closeEnrollment?: string | null
	timezone: string
	initialPhase: CohortEnrollmentPhase
	initialOpenDateString: string | null
	defaultCouponExpiresIso?: string | null
	enrollPricingProps?: CohortEnrollPricingProps
	enrollButton?: React.ReactNode
}) {
	const { phase, mobileCta, knownIdentity } = useLiveCohortCta({
		openEnrollment,
		closeEnrollment,
		initialPhase,
		productState,
		hasActiveProduct,
		productName,
	})
	const couponExpired = useCouponExpired(defaultCouponExpiresIso)
	const openDateString = useLiveOpenDateString({
		phase,
		openEnrollment,
		timezone,
		initialOpenDateString,
	})

	if (mobileCta === 'waitlist' || mobileCta === 'on-waitlist') {
		return (
			<div className="not-prose mx-auto my-8 flex max-w-xl flex-col items-center gap-2.5 text-center">
				{mobileCta === 'on-waitlist' ? (
					<p className={`${TYPE.subhead} flex items-center gap-2`}>
						<CheckCircle
							className="text-primary size-5 shrink-0"
							aria-hidden="true"
						/>
						You are on the waitlist
					</p>
				) : (
					<WaitlistForm
						actionLabel="Join Waitlist"
						productName={productName}
						surface="cohort-page"
						knownIdentity={knownIdentity}
					/>
				)}
				{phase === 'before-open' && openDateString ? (
					<p className="text-muted-foreground text-sm">
						Enrollment opens {openDateString}
					</p>
				) : null}
			</div>
		)
	}

	if (mobileCta !== 'enroll') return null
	if (enrollPricingProps) {
		return (
			<CohortEnrollPricingButton
				pricingProps={enrollPricingProps}
				defaultCouponExpiresIso={defaultCouponExpiresIso}
			/>
		)
	}
	return (
		<React.Fragment key={couponExpired ? 'post-expiry' : 'pre-expiry'}>
			{enrollButton}
		</React.Fragment>
	)
}

/**
 * Single enrollment-window gate for `<CanEnroll>`, `<WaitlistOnly>`, inline
 * `<CohortContentList>`, and the bottom curriculum list on the static shell.
 */
export function CohortStaticEnrollmentGate({
	showWhen,
	hasInlineContentListTag = false,
	productState,
	hasActiveProduct,
	openEnrollment,
	closeEnrollment,
	initialPhase,
	children,
}: {
	showWhen: 'enroll' | 'waitlist' | 'bottom-contents'
	hasInlineContentListTag?: boolean
	productState: string | undefined
	hasActiveProduct: boolean
	openEnrollment?: string | null
	closeEnrollment?: string | null
	initialPhase: CohortEnrollmentPhase
	children: React.ReactNode
}) {
	const phase = useLiveEnrollmentPhase({
		openEnrollment,
		closeEnrollment,
		initialPhase,
	})
	const { mobileCta, curriculumAnnounced } = cohortCallsToAction({
		phase,
		productState,
		allowPurchase: undefined,
		hasCohortAccess: false,
		isOnWaitlist: false,
		hasActiveProduct,
		bypassSoldOut: false,
	})

	if (showWhen === 'enroll') {
		return mobileCta === 'enroll' ? <>{children}</> : null
	}
	if (showWhen === 'waitlist') {
		return mobileCta === 'waitlist' || mobileCta === 'on-waitlist' ? (
			<>{children}</>
		) : null
	}
	const showsInline = mobileCta === 'enroll' && hasInlineContentListTag
	return !curriculumAnnounced || showsInline ? null : <>{children}</>
}

/**
 * Static-shell `<HasDiscount>` guard: drops sale copy at the exact coupon
 * expiry instant even if the cached HTML was built before expiry.
 */
export function CohortStaticHasDiscount({
	hasDiscount,
	expiresIso,
	fallback,
	children,
}: {
	hasDiscount: boolean
	expiresIso: string | null
	fallback?: React.ReactNode
	children: React.ReactNode
}) {
	const expired = useCouponExpired(expiresIso)
	if (!hasDiscount || expired) {
		return fallback ? <>{fallback}</> : null
	}
	return <>{children}</>
}

export function CohortStaticDiscountDeadline({
	format,
	expiresIso,
}: {
	format?: 'short' | 'long'
	expiresIso: string | null
}) {
	const expired = useCouponExpired(expiresIso)
	if (!expiresIso || expired) return null
	return <DiscountDeadline format={format} expires={expiresIso} />
}

export function CohortStaticDiscountCountdown({
	expiresIso,
}: {
	expiresIso: string | null
}) {
	const expired = useCouponExpired(expiresIso)
	if (!expiresIso || expired) return null
	return <DiscountCountdown date={new Date(expiresIso)} />
}

/**
 * Static-shell inline MDX price display (`<PricingInline>`): renders the
 * cached public price initially, refetches live pricing from
 * `/api/coursebuilder/prices-formatted`, and immediately discards any
 * pre-expiry price at `defaultCouponExpiresIso` so a failed refresh can never
 * leave an ended discount on screen.
 */
export function CohortStaticPricingInline({
	type,
	productId,
	pricingDataLoader,
	defaultCouponExpiresIso,
}: {
	type: 'original' | 'discounted'
	productId?: string
	pricingDataLoader: Promise<PricingData>
	defaultCouponExpiresIso: string | null
}) {
	return (
		<React.Suspense
			fallback={
				<span className="bg-muted inline-block h-6 w-16 animate-pulse rounded" />
			}
		>
			<CohortStaticPricingInlineContent
				type={type}
				productId={productId}
				pricingDataLoader={pricingDataLoader}
				defaultCouponExpiresIso={defaultCouponExpiresIso}
			/>
		</React.Suspense>
	)
}

function CohortStaticPricingInlineContent({
	type,
	productId,
	pricingDataLoader,
	defaultCouponExpiresIso,
}: {
	type: 'original' | 'discounted'
	productId?: string
	pricingDataLoader: Promise<PricingData>
	defaultCouponExpiresIso: string | null
}) {
	const initialData = React.use(pricingDataLoader)
	const couponExpired = useCouponExpired(defaultCouponExpiresIso)
	const [liveState, setLiveState] = React.useState<{
		price: FormattedPrice
		afterExpiry: boolean
	} | null>(null)

	React.useEffect(() => {
		if (!productId) return
		let cancelled = false
		let fetchedPostExpiry = false
		if (couponExpired) {
			setLiveState((prev) => (prev?.afterExpiry ? prev : null))
		}
		const load = () => {
			void fetchLiveCohortPrice(productId, couponExpired).then((price) => {
				if (!cancelled && price) {
					if (couponExpired) fetchedPostExpiry = true
					setLiveState({ price, afterExpiry: couponExpired })
				}
			})
		}
		load()
		if (!couponExpired) {
			return () => {
				cancelled = true
			}
		}
		const onReturn = () => {
			if (
				fetchedPostExpiry ||
				(typeof document !== 'undefined' &&
					document.visibilityState === 'hidden')
			) {
				return
			}
			load()
		}
		if (typeof document !== 'undefined') {
			document.addEventListener('visibilitychange', onReturn)
		}
		if (typeof window !== 'undefined') {
			window.addEventListener('focus', onReturn)
		}
		return () => {
			cancelled = true
			if (typeof document !== 'undefined') {
				document.removeEventListener('visibilitychange', onReturn)
			}
			if (typeof window !== 'undefined') {
				window.removeEventListener('focus', onReturn)
			}
		}
	}, [productId, couponExpired])

	// Never display a pre-expiry live price once the coupon has expired.
	const usableLivePrice =
		liveState && (!couponExpired || liveState.afterExpiry)
			? liveState.price
			: null
	const formattedPrice = usableLivePrice ?? initialData?.formattedPrice
	const price =
		type === 'original' || (couponExpired && !usableLivePrice)
			? formattedPrice?.unitPrice
			: formattedPrice?.calculatedPrice

	if (!price) return null
	return <>${Math.floor(price)}</>
}
