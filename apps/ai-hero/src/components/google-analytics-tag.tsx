'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { ID_PATH } from '@/lib/tidy-address'
import { GoogleAnalytics } from '@next/third-parties/google'

/**
 * Google Analytics, for as long as the tab stays open. In a tab that opened on
 * an `ID_PATH` it starts on the next page that isn't one.
 */
export function GoogleAnalyticsTag({ id }: { id: string }) {
	const named = ID_PATH.test(usePathname() ?? '')
	const [started, setStarted] = useState(!named)

	useEffect(() => {
		if (!named) setStarted(true)
	}, [named])

	return started ? <GoogleAnalytics gaId={id} /> : null
}
