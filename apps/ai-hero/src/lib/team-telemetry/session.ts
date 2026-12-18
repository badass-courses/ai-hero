import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import { getServerAuthSession } from '@/server/auth'

import { privateHeaders as headers } from './methods'

export const failure = (status: number) =>
	new Response(null, { status, headers })

export function sessionOnly(
	action: (userId: string, request: Request) => Promise<Response>,
) {
	return async (request: Request) => {
		if (isPreviewDeployment()) return failure(404)
		if (request.headers.has('authorization')) return failure(401)
		try {
			const { session } = await getServerAuthSession()
			const userId = session?.user?.id
			return userId ? await action(userId, request) : failure(401)
		} catch {
			// Database errors can include query parameters, including raw tokens.
			return failure(503)
		}
	}
}
