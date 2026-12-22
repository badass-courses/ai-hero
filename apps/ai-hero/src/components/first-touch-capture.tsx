'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { useConvertkitSubscriberUrlParam } from '@/hooks/use-convertkit-subscriber-url-param'
import { captureFirstTouch, refreshGA4Identity } from '@/utils/first-touch'

// gtag loads after hydration, then sets or rolls over its cookies. Until it
// does, a returning visitor still carries the previous visit's session.
const GA4_REFRESH_DELAYS_MS = [0, 2_000, 5_000, 10_000]

export function FirstTouchCapture() {
	useConvertkitSubscriberUrlParam()
	const pathname = usePathname()

	useEffect(() => {
		captureFirstTouch()
	}, [])

	useEffect(() => {
		const timers = GA4_REFRESH_DELAYS_MS.map((delay) =>
			setTimeout(refreshGA4Identity, delay),
		)
		return () => timers.forEach((timer) => clearTimeout(timer))
	}, [pathname])

	return null
}
