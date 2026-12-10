/** Preview checkout markup must not carry the canonical site's origin. */
export function checkoutCancelUrl(origin: string, path: string, preview: boolean) {
	return preview ? path || '/' : `${origin}${path}`
}
