import queryString from 'query-string'

const storageKey = (sent: string) => `confirm-address:${sent}`

/**
 * A link to a page that shows the reader where an email went. The address stays
 * in this browser tab, and the link only says which one to show: links end up
 * in browser history and request logs. Without storage the page says "your
 * email address" instead.
 */
export function confirmUrl(
	email: string | null | undefined,
	path = '/confirm',
	query: Record<string, string> = {},
) {
	let sent: string | undefined
	if (email) {
		try {
			const id = Date.now().toString(36)
			window.sessionStorage.setItem(storageKey(id), email)
			sent = id
		} catch {
			// Storage is off or full.
		}
	}
	return queryString.stringifyUrl({ url: path, query: { sent, ...query } })
}

/** The address a {@link confirmUrl} link was made for, in the tab that made it. */
export function readConfirmAddress(sent: string | null) {
	if (!sent) return null
	try {
		return window.sessionStorage.getItem(storageKey(sent))
	} catch {
		return null
	}
}
