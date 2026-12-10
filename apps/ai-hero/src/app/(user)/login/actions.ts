import 'server-only'

import { headers } from 'next/headers'
import { NextRequest } from 'next/server'
import { LOGIN_CSRF_PATH, parseLoginCsrfToken } from '@/lib/login-csrf'
import { previewDeploymentOrigin } from '@/lib/preview-deployment.mjs'
import { GET } from '@/server/auth'

// A page render can use an existing cookie but cannot set a new one. If
// Auth.js would replace it, let the browser fetch a matching token/cookie pair.
export async function readLoginCsrfToken() {
	const origin = previewDeploymentOrigin()
	if (!origin) return undefined
	const cookie = (await headers()).get('cookie')
	if (!cookie) return undefined

	try {
		const response = await GET(
			new NextRequest(origin + LOGIN_CSRF_PATH, {
				headers: { cookie },
			}),
		)
		if (
			response.headers
				.getSetCookie()
				.some((value) => /^(?:__Host-)?authjs\.csrf-token=/.test(value))
		)
			return undefined
		return await parseLoginCsrfToken(response)
	} catch {
		return undefined
	}
}
