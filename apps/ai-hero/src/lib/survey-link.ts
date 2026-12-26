/**
 * The id and hash of the email link that opened this survey in this tab, also
 * after a reload. The head script stores them: see `tidy-address.ts`.
 */
export function readSurveyLink(pathname: string): {
	subscriberId?: string
	shKit?: string
} {
	try {
		return JSON.parse(
			window.sessionStorage.getItem(`reader-link:${pathname}`) ?? '{}',
		)
	} catch {
		// Rendering on the server, or storage is off.
		return {}
	}
}
