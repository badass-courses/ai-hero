// Ported from @coursebuilder/next's login CSRF helpers (course-builder #1341).
export const LOGIN_CSRF_PATH = '/api/auth/csrf'

export async function parseLoginCsrfToken(response: Response) {
	if (!response.ok) return undefined
	const body: unknown = await response.json().catch(() => undefined)
	if (
		body &&
		typeof body === 'object' &&
		'csrfToken' in body &&
		typeof body.csrfToken === 'string' &&
		body.csrfToken
	)
		return body.csrfToken
}

export async function fetchLoginCsrfToken() {
	try {
		return await parseLoginCsrfToken(
			await fetch(LOGIN_CSRF_PATH, {
				credentials: 'same-origin',
				cache: 'no-store',
				redirect: 'error',
			}),
		)
	} catch {
		return undefined
	}
}
