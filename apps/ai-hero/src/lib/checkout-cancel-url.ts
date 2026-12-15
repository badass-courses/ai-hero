/** Preview checkout markup must not carry the canonical site's origin. */
export function checkoutCancelUrl(origin: string, path: string, preview: boolean) {
	return preview ? path || '/' : `${origin}${path}`
}

/** Checkout sends an absolute return URL, even when the browser supplied a path. */
export function resolveCheckoutCancelUrl(siteUrl: string, input: string) {
	const origin = new URL(siteUrl).origin
	const fallback = checkoutCancelUrl(origin, '/', false)
	const value = input.trim()
	if (!value || value.startsWith('//')) return fallback
	// The URL parser silently strips some control characters and treats
	// backslashes as slashes for HTTP(S). Do not let those change the URL form.
	for (const char of value) {
		if (char < ' ' || char === '\\') return fallback
	}

	let destination: URL
	try {
		destination = new URL(value, fallback)
	} catch {
		return fallback
	}
	if (
		(destination.protocol !== 'https:' && destination.protocol !== 'http:') ||
		destination.origin !== origin ||
		destination.username ||
		destination.password
	) {
		return fallback
	}

	return destination.href
}
