import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'

// Match Next's automatic OPTIONS response outside preview.
function preflight(allow: string) {
	return isPreviewDeployment()
		? new Response(null, { status: 404 })
		: new Response(null, { status: 204, headers: { Allow: allow } })
}

export const getPreflight = () => preflight('GET, HEAD, OPTIONS')
export const postPreflight = () => preflight('OPTIONS, POST')
