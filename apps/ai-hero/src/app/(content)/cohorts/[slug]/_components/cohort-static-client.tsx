'use client'

import * as React from 'react'
import { WaitlistForm } from '@/components/cohort-waitlist-form'
import { TYPE } from '@/components/landing/type'
import { DiscountCountdown } from '@/components/mdx/mdx-components'
import { DiscountDeadline } from '@/components/pricing/discount-deadline'
import type { PricingData } from '@/components/pricing/pricing-inline'
import { useCtaGate } from '@/hooks/use-cta-gate'
import type { Cohort } from '@/lib/cohort'
import { formatOpensIn } from '@/lib/cohort-opening'
import { buildCourseSchema } from '@/lib/course-schema'
import { isOnCohortWaitlist } from '@/lib/cta-gating'
import { CheckCircle } from 'lucide-react'

import type { FormattedPrice } from '@coursebuilder/commerce/types'

import {
	cohortCallsToAction,
	cohortEnrollmentPhase,
	type CohortEnrollmentPhase,
	type CohortMobileCta,
} from './cohort-coming-soon'
import { CohortPricingWidgetContainer } from './cohort-pricing-widget-container'
import { CohortSidebar } from './cohort-sidebar'

const MAX_TIMEOUT_MS = 2_147_483_647
const LIVE_PRICE_CACHE_TTL_MS = 15_000

function nextEnrollmentBoundaryMs(
	phase: CohortEnrollmentPhase,
	openEnrollment: string | null | undefined,
	closeEnrollment: string | null | undefined,
	nowMs: number,
): number | null {
	if (phase === 'before-open' && openEnrollment) {
		const openMs = Date.parse(openEnrollment)
		if (Number.isFinite(openMs) && openMs > nowMs) {
			// Bounds in cohortEnrollmentPhase are exclusive (`<= openEnrollment` is
			// before-open), so schedule +1ms after the exact boundary instant.
			return openMs - nowMs + 1
		}
	}
	if (phase === 'open' && closeEnrollment) {
		const closeMs = Date.parse(closeEnrollment)
		if (Number.isFinite(closeMs) && closeMs > nowMs) {
			return closeMs - nowMs + 1
		}
	}
	return null
}

/**
 * Keeps a static-shell cohort surface aligned with the live clock across
 * `openEnrollment` and `closeEnrollment`. Starts with the server-rendered
 * `initialPhase` (zero hydration mismatch), immediately corrects on mount if
 * the cached HTML crossed a boundary, and schedules a timer for the next
 * boundary so open tabs flip live.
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
		let timer: ReturnType<typeof setTimeout> | undefined

		const sync = () => {
			const now = new Date()
			const nextPhase = cohortEnrollmentPhase({
				now,
				openEnrollment,
				closeEnrollment,
			})
			setPhase(nextPhase)

			const delay = nextEnrollmentBoundaryMs(
				nextPhase,
				openEnrollment,
				closeEnrollment,
				now.getTime(),
			)
			if (delay !== null && delay <= MAX_TIMEOUT_MS) {
				timer = setTimeout(sync, Math.max(1, delay))
			}
		}

		sync()
		return () => {
			if (timer !== undefined) clearTimeout(timer)
		}
	}, [openEnrollment, closeEnrollment])

	return phase
}

/**
 * Tracks whether a coupon deadline has passed against the live client clock.
 * Starts `false` on SSR/initial hydration (SSR already drops expired coupons
 * at render time), corrects immediately on mount if cached HTML outlived the
 * deadline, and flips at the exact expiry instant while the tab is open.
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

		let timer: ReturnType<typeof setTimeout> | undefined
		const check = () => {
			const remaining = expiresMs - Date.now()
			if (remaining <= 0) {
				setExpired(true)
			} else {
				setExpired(false)
				if (remaining <= MAX_TIMEOUT_MS) {
					timer = setTimeout(check, Math.max(1, remaining + 1))
				}
			}
		}

		check()
		return () => {
			if (timer !== undefined) clearTimeout(timer)
		}
	}, [expiresIso])

	return expired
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
	forceRefresh = false,
): Promise<FormattedPrice | null> {
	const now = Date.now()
	const existing = livePriceCache.get(productId)
	if (
		!forceRefresh &&
		existing &&
		now - existing.fetchedAt < LIVE_PRICE_CACHE_TTL_MS
	) {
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
	livePriceCache.set(productId, { fetchedAt: now, promise })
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

/**
 * Static-shell wrapper around {@link CohortPricingWidgetContainer} that
 * resolves waitlist status and known reader identity on the client and
 * re-renders at enrollment open/close boundaries.
 */
export function CohortStaticPricingRail({
	openEnrollment,
	closeEnrollment,
	initialPhase,
	timezone,
	enrollmentOpenDateString,
	...props
}: Omit<
	React.ComponentProps<typeof CohortPricingWidgetContainer>,
	'isOnWaitlist' | 'knownIdentity'
> & {
	openEnrollment?: string | null
	closeEnrollment?: string | null
	initialPhase: CohortEnrollmentPhase
	timezone: string
}) {
	const phase = useLiveEnrollmentPhase({
		openEnrollment,
		closeEnrollment,
		initialPhase,
	})
	const { subscriber } = useCtaGate()
	const productName = props.product?.name ?? props.products?.[0]?.name
	const isOnWaitlist = isOnCohortWaitlist(subscriber, productName)
	const knownIdentity = Boolean(subscriber?.hasIdentity)
	const liveOpenDateString =
		phase === 'before-open' && openEnrollment
			? formatOpensIn(new Date(openEnrollment), timezone, new Date())
			: enrollmentOpenDateString

	return (
		<CohortPricingWidgetContainer
			{...props}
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
	enrollButton: React.ReactNode
}) {
	const { phase, mobileCta, knownIdentity } = useLiveCohortCta({
		openEnrollment,
		closeEnrollment,
		initialPhase,
		productState,
		hasActiveProduct,
		productName,
	})

	if (mobileCta === 'waitlist' || mobileCta === 'on-waitlist') {
		const openDateString =
			phase === 'before-open' && openEnrollment
				? formatOpensIn(new Date(openEnrollment), timezone, new Date())
				: initialOpenDateString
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
	return <>{enrollButton}</>
}

export function CohortStaticCanEnroll({
	productState,
	hasActiveProduct,
	openEnrollment,
	closeEnrollment,
	initialPhase,
	children,
}: {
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
	const { mobileCta } = cohortCallsToAction({
		phase,
		productState,
		allowPurchase: undefined,
		hasCohortAccess: false,
		isOnWaitlist: false,
		hasActiveProduct,
		bypassSoldOut: false,
	})
	return mobileCta === 'enroll' ? <>{children}</> : null
}

export function CohortStaticWaitlistOnly({
	productState,
	hasActiveProduct,
	openEnrollment,
	closeEnrollment,
	initialPhase,
	children,
}: {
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
	const { mobileCta } = cohortCallsToAction({
		phase,
		productState,
		allowPurchase: undefined,
		hasCohortAccess: false,
		isOnWaitlist: false,
		hasActiveProduct,
		bypassSoldOut: false,
	})
	return mobileCta === 'waitlist' || mobileCta === 'on-waitlist' ? (
		<>{children}</>
	) : null
}

export function CohortStaticInlineContentList({
	productState,
	hasActiveProduct,
	openEnrollment,
	closeEnrollment,
	initialPhase,
	children,
}: {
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
	const { mobileCta } = cohortCallsToAction({
		phase,
		productState,
		allowPurchase: undefined,
		hasCohortAccess: false,
		isOnWaitlist: false,
		hasActiveProduct,
		bypassSoldOut: false,
	})
	return mobileCta === 'enroll' ? <>{children}</> : null
}

export function CohortStaticBottomContents({
	hasInlineContentListTag,
	productState,
	hasActiveProduct,
	openEnrollment,
	closeEnrollment,
	initialPhase,
	children,
}: {
	hasInlineContentListTag: boolean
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
 * cached public price initially, refetches the live price from
 * `/api/coursebuilder/prices-formatted` on mount and across coupon expiry,
 * and never shows an expired discounted price after `defaultCouponExpiresIso`.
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
	const [livePrice, setLivePrice] = React.useState<FormattedPrice | null>(null)

	React.useEffect(() => {
		if (!productId) return
		let cancelled = false
		void fetchLiveCohortPrice(productId, couponExpired).then((price) => {
			if (!cancelled && price) {
				setLivePrice(price)
			}
		})
		return () => {
			cancelled = true
		}
	}, [productId, couponExpired])

	const formattedPrice = livePrice ?? initialData?.formattedPrice
	let price: number | undefined
	if (type === 'original') {
		price = formattedPrice?.unitPrice
	} else if (!livePrice && couponExpired) {
		// Coupon already expired before live refetch returned: show full unit price,
		// never the expired sale price.
		price = formattedPrice?.unitPrice
	} else {
		price = formattedPrice?.calculatedPrice
	}

	if (!price) return null
	return <>${Math.floor(price)}</>
}

export type PublicOfferMetadataSeed = {
	title: string
	description?: string
	url: string
	startsAt?: string
	endsAt?: string
	unitAmount?: number | null
	quantityAvailable?: number
	openEnrollment?: string | null
	closeEnrollment?: string | null
}

/**
 * Keeps JSON-LD structured data honest across enrollment open/close boundaries
 * even when served from a cached ISR response: drops the `Offer` immediately
 * once `closeEnrollment` passes and exposes the public `Course` offer once
 * `openEnrollment` arrives.
 */
export function CohortStaticMetadataSwitch({
	productState,
	hasActiveProduct,
	openEnrollment,
	closeEnrollment,
	initialPhase,
	withOffer,
	withoutOffer,
	publicOfferSeed,
}: {
	productState: string | undefined
	hasActiveProduct: boolean
	openEnrollment?: string | null
	closeEnrollment?: string | null
	initialPhase: CohortEnrollmentPhase
	withOffer: React.ReactNode
	withoutOffer: React.ReactNode
	publicOfferSeed?: PublicOfferMetadataSeed | null
}) {
	const phase = useLiveEnrollmentPhase({
		openEnrollment,
		closeEnrollment,
		initialPhase,
	})
	const initialOfferInJsonLd = cohortCallsToAction({
		phase: initialPhase,
		productState,
		allowPurchase: undefined,
		hasCohortAccess: false,
		isOnWaitlist: false,
		hasActiveProduct,
		bypassSoldOut: false,
	}).offerInJsonLd
	const liveOfferInJsonLd = cohortCallsToAction({
		phase,
		productState,
		allowPurchase: undefined,
		hasCohortAccess: false,
		isOnWaitlist: false,
		hasActiveProduct,
		bypassSoldOut: false,
	}).offerInJsonLd

	if (!liveOfferInJsonLd) {
		return <>{withoutOffer}</>
	}

	if (initialOfferInJsonLd) {
		return <>{withOffer}</>
	}

	// Transitioned from before-open -> open after ISR render: build the live
	// public Course Offer JSON-LD with current time so Googlebot sees InStock.
	if (!publicOfferSeed) {
		return <>{withoutOffer}</>
	}

	const liveCourseJsonLd = buildCourseSchema({
		title: publicOfferSeed.title,
		description: publicOfferSeed.description,
		url: publicOfferSeed.url,
		startsAt: publicOfferSeed.startsAt,
		endsAt: publicOfferSeed.endsAt,
		quantityAvailable: publicOfferSeed.quantityAvailable ?? -1,
		product: {
			price:
				publicOfferSeed.unitAmount != null
					? { unitAmount: publicOfferSeed.unitAmount }
					: null,
			fields: {
				openEnrollment: publicOfferSeed.openEnrollment ?? undefined,
				closeEnrollment: publicOfferSeed.closeEnrollment ?? undefined,
			},
		},
		now: new Date(),
	})

	return (
		<script
			id="course-jsonld"
			type="application/ld+json"
			dangerouslySetInnerHTML={{
				__html: JSON.stringify(liveCourseJsonLd).replace(/</g, '\\u003c'),
			}}
		/>
	)
}
