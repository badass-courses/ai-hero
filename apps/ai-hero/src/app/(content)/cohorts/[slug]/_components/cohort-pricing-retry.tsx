'use client'

import * as React from 'react'

import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'

/**
 * Watches `Pricing.Root` status after a sale coupon deadline passes. If the
 * post-expiry `/api/coursebuilder/prices-formatted` fetch fails (entering
 * `Price Load Failed`), calls `onRetry` when the reader returns to the tab via
 * `visibilitychange` (to visible) or window `focus`. Does nothing while the
 * quote is healthy so user state (team seats, PPP toggle) is never reset.
 */
export function PricingErrorRetryOnReturn({
	active,
	onRetry,
}: {
	active: boolean
	onRetry: () => void
}) {
	const { status } = Pricing.usePricing()

	React.useEffect(() => {
		if (!active || status !== 'error') return
		let fired = false
		const handleReturn = () => {
			if (fired) return
			if (
				typeof document !== 'undefined' &&
				document.visibilityState === 'hidden'
			) {
				return
			}
			fired = true
			onRetry()
		}
		if (typeof document !== 'undefined') {
			document.addEventListener('visibilitychange', handleReturn)
		}
		if (typeof window !== 'undefined') {
			window.addEventListener('focus', handleReturn)
		}
		return () => {
			if (typeof document !== 'undefined') {
				document.removeEventListener('visibilitychange', handleReturn)
			}
			if (typeof window !== 'undefined') {
				window.removeEventListener('focus', handleReturn)
			}
		}
	}, [active, status, onRetry])

	return null
}
