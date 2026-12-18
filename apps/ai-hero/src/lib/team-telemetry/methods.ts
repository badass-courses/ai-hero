import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'

export const privateHeaders = { 'Cache-Control': 'private, no-store' }

// Next's automatic OPTIONS and 405 responses bypass the deployment and cache policy.
export function methodResponse(status: 204 | 405, allow: string) {
	return () =>
		isPreviewDeployment()
			? new Response(null, { status: 404, headers: privateHeaders })
			: new Response(null, {
					status,
					headers: { ...privateHeaders, Allow: allow },
				})
}

const readMethods = 'GET, HEAD, OPTIONS'
export const readOptions = methodResponse(204, readMethods)
export const readOnly = methodResponse(405, readMethods)
