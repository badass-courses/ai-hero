'use client'

import { useEffect } from 'react'

/**
 * Old anchors that moved to another page (docs/guide/urls.json's aliases).
 * When the URL's anchor has no element here, go to the heading that took it
 * over. Only the browser can: it never sends the anchor to the server.
 */
export function AnchorAliases({ aliases }: { aliases: Record<string, string> }) {
	useEffect(() => {
		const follow = () => {
			const anchor = decodeURIComponent(window.location.hash.slice(1))
			const to = Object.hasOwn(aliases, anchor) ? aliases[anchor] : undefined
			if (to && !document.getElementById(anchor)) window.location.replace(to)
		}
		follow()
		window.addEventListener('hashchange', follow)
		return () => window.removeEventListener('hashchange', follow)
	}, [aliases])
	return null
}
