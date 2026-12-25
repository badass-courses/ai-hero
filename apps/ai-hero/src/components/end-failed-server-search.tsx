'use client'

import {
	useInstantSearchContext,
	useRSCContext,
	wrapPromiseWithState,
} from 'react-instantsearch-core'

/**
 * Ends a server render whose search failed.
 *
 * InstantSearchNext holds the server render until results arrive, but it only
 * listens for results. When the search fails instead, that wait never ends and
 * the render hangs until the platform kills it. This makes the failure end the
 * wait, so the render fails as soon as the search client gives up. These pages
 * are cached: Next.js keeps serving the last good copy and tries again soon.
 *
 * Put it first inside `InstantSearchNext`, before anything that searches.
 */
export function EndFailedServerSearch() {
	const search = useInstantSearchContext()
	const { waitForResultsRef } = useRSCContext()
	const waiting = waitForResultsRef?.current

	if (
		typeof window === 'undefined' &&
		waitForResultsRef &&
		waiting?.status === 'pending'
	) {
		const failed = new Promise<never>((_, reject) => {
			// A new error, because the client's own carries the whole request.
			search.once('error', (error) => {
				reject(new Error(`Search failed: ${error.message}`))
			})
		})
		waitForResultsRef.current = wrapPromiseWithState(
			Promise.race([waiting, failed]),
		)
	}

	return null
}
