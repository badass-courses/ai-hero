'use client'

import * as React from 'react'
import { WaitlistForm } from '@/components/cohort-waitlist-form'
import { TYPE } from '@/components/landing/type'
import { useCtaGate } from '@/hooks/use-cta-gate'
import type { Cohort } from '@/lib/cohort'
import { isOnCohortWaitlist } from '@/lib/cta-gating'
import { CheckCircle } from 'lucide-react'

import type { CohortMobileCta } from './cohort-coming-soon'
import { CohortPricingWidgetContainer } from './cohort-pricing-widget-container'
import { CohortSidebar } from './cohort-sidebar'

/**
 * Static-shell wrapper around {@link CohortSidebar} that promotes `waitlist`
 * to `on-waitlist` after hydration when the shared CTA gate recognizes a
 * returning waitlist subscriber. Shares React Query cache with `Navigation`.
 */
export function CohortStaticSidebar({
	cohort,
	mobileCta,
	productName,
	children,
}: {
	cohort: Cohort
	mobileCta: CohortMobileCta
	productName?: string
	children: React.ReactNode
}) {
	const { subscriber } = useCtaGate()
	const resolvedMobileCta: CohortMobileCta =
		mobileCta === 'waitlist' && isOnCohortWaitlist(subscriber, productName)
			? 'on-waitlist'
			: mobileCta

	return (
		<CohortSidebar cohort={cohort} mobileCta={resolvedMobileCta}>
			{children}
		</CohortSidebar>
	)
}

/**
 * Static-shell wrapper around {@link CohortPricingWidgetContainer} that
 * resolves waitlist status and known reader identity on the client via the
 * shared CTA gate rather than reading cookies during SSR.
 */
export function CohortStaticPricingRail(
	props: Omit<
		React.ComponentProps<typeof CohortPricingWidgetContainer>,
		'isOnWaitlist' | 'knownIdentity'
	>,
) {
	const { subscriber } = useCtaGate()
	const productName = props.product?.name ?? props.products?.[0]?.name
	const isOnWaitlist = isOnCohortWaitlist(subscriber, productName)
	const knownIdentity = Boolean(subscriber?.hasIdentity)

	return (
		<CohortPricingWidgetContainer
			{...props}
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
 * Static-shell wrapper for inline `<Enroll>` waitlist blocks in MDX.
 */
export function CohortStaticInlineWaitlist({
	productName,
	enrollmentOpensLater,
	enrollmentOpenDateString,
}: {
	productName: string
	enrollmentOpensLater: boolean
	enrollmentOpenDateString: string | null
}) {
	const { subscriber } = useCtaGate()
	const isOnWaitlist = isOnCohortWaitlist(subscriber, productName)
	const knownIdentity = Boolean(subscriber?.hasIdentity)

	return (
		<div className="not-prose mx-auto my-8 flex max-w-xl flex-col items-center gap-2.5 text-center">
			{isOnWaitlist ? (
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
			{enrollmentOpensLater && enrollmentOpenDateString ? (
				<p className="text-muted-foreground text-sm">
					Enrollment opens {enrollmentOpenDateString}
				</p>
			) : null}
		</div>
	)
}
