import React from 'react'
import { useSearchParams } from 'next/navigation'
import { setSubscriberIdFromUrl } from '@/lib/convertkit'

/**
 * Sets the Kit id an email link carried as a cookie. The head script has taken
 * it off the address by now, unless the page needs it there: see
 * `tidy-address.ts`.
 *
 * @returns {boolean} cookieReady - True when the subscriber cookie has been set or the link had no id
 */
export function useConvertkitSubscriberUrlParam(): boolean {
	const searchParams = useSearchParams()
	const [linkSubscriberId] = React.useState(() =>
		typeof window === 'undefined' ? undefined : window.aihReaderId,
	)
	const subscriberId = linkSubscriberId || searchParams.get('ck_subscriber_id')
	const [cookieReady, setCookieReady] = React.useState(!subscriberId)

	React.useEffect(() => {
		if (!subscriberId || cookieReady) return
		setSubscriberIdFromUrl(subscriberId).then(() => {
			// Mark cookie as ready so dependent queries can run
			setCookieReady(true)
			delete window.aihReaderId
		})
	}, [subscriberId, cookieReady])

	return cookieReady
}
