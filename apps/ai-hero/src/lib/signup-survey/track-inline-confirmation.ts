// Only call this in branches that replace a /confirm navigation. A virtual
// page view is not provider confirmation. Never copy its legacy query string.
export function trackInlineSignupConfirmation() {
	if (process.env.NODE_ENV === 'development') return
	const destinations = [
		process.env.NEXT_PUBLIC_GOOGLE_ANALYTICS,
		process.env.NEXT_PUBLIC_GOOGLE_ADS_ID,
	].filter(Boolean)
	if (!destinations.length) return

	const target = window as Window & { dataLayer?: unknown[] }
	const queue = (target.dataLayer ??= [])
	// gtag's data layer expects its arguments object, not a plain object event.
	function gtag(..._command: unknown[]) {
		queue.push(arguments)
	}
	gtag('event', 'page_view', {
		page_location: new URL('/confirm', window.location.origin).href,
		send_to: destinations.join(','),
	})
}
