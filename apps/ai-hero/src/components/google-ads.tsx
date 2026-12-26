'use client'

import { useState } from 'react'
import { usePathname } from 'next/navigation'
import Script from 'next/script'
import { ID_PATH } from '@/lib/tidy-address'

/**
 * The Ads tag, for as long as the tab stays open. A tab that opened on an
 * `ID_PATH` goes without until its next full load.
 */
export function GoogleAds({ id }: { id: string }) {
	const pathname = usePathname()
	const [skipped] = useState(() => ID_PATH.test(pathname ?? ''))
	if (skipped) return null

	return (
		<>
			<Script
				src={`https://www.googletagmanager.com/gtag/js?id=${id}`}
				strategy="afterInteractive"
			/>
			<Script id="google-ads-remarketing" strategy="afterInteractive">
				{`
					window.dataLayer = window.dataLayer || [];
					function gtag(){window.dataLayer.push(arguments);}
					gtag('js', new Date());
					gtag('config', '${id}');
				`}
			</Script>
		</>
	)
}
