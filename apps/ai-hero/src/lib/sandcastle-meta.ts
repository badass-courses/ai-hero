const TITLE_LIMIT = 65
const DESCRIPTION_FLOOR = 70
const DESCRIPTION_TAIL =
	'Sandcastle docs for running coding agents in a sandbox.'

/**
 * The page title, with the site suffix dropped when the whole thing would be
 * cut off in search results. The page's own title is never shortened.
 */
export function sandcastleTitle(pageTitle: string) {
	const full = `${pageTitle} | Sandcastle docs | AI Hero`
	return full.length <= TITLE_LIMIT ? full : `${pageTitle} | Sandcastle docs`
}

/**
 * The synced docs' first sentence is often too short to say anything in a
 * search result ("A run can take several iterations."). Short ones get a fixed
 * line saying what the docs are; longer ones are left as written.
 */
export function sandcastleDescription(description: string, fallback: string) {
	const text = description.trim() || fallback.trim()
	if (!text || text.length >= DESCRIPTION_FLOOR) return text
	return `${text} ${DESCRIPTION_TAIL}`
}
