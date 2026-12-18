import type { NextRequest } from 'next/server'
import { headers, patGrants } from '../../mcp/auth'
import { discover, httpRead } from '../../mcp/server'

export const maxDuration = 60
function error(status: number, code: string) {
	return Response.json(
		{ error: { code } },
		{
			status,
			headers: {
				...headers,
				...(status === 401
					? { 'WWW-Authenticate': 'Bearer realm="AI Hero"' }
					: {}),
			},
		},
	)
}
export async function GET(request: NextRequest) {
	const url = new URL(request.url)
	const origin = request.headers.get('origin')
	if (origin !== null && origin !== url.origin) return error(403, 'forbidden')
	const grants = await patGrants(request).catch(() => undefined)
	if (grants === undefined) return error(503, 'unavailable')
	if (!grants) return error(401, 'unauthenticated')
	if (!grants.size) return error(403, 'forbidden')
	if (request.method === 'GET' && url.pathname === '/api/capabilities')
		return Response.json({ capabilities: discover(grants) }, { headers })
	const name = /^\/api\/capabilities\/([a-z0-9_]+)$/.exec(url.pathname)?.[1]
	if (!name || request.method !== 'POST') return error(403, 'forbidden')
	if (
		request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
		'application/json'
	)
		return error(415, 'expected_json')
	let input: unknown
	try {
		input = await request.json()
	} catch {
		return error(400, 'invalid_arguments')
	}
	try {
		const response = await httpRead(grants, name, input)
		if (!response.ok) {
			const failure = await response.json().catch(() => null)
			if (response.status === 403) return error(403, 'forbidden')
			if (response.status === 400) return error(400, 'invalid_arguments')
			if (failure?.code === 'not_found') return error(404, 'not_found')
			if (failure?.code === 'refused') return error(422, 'refused')
			return error(503, 'unavailable')
		}
		return new Response(response.body, {
			headers: { ...headers, 'content-type': 'application/json' },
		})
	} catch {
		return error(503, 'unavailable')
	}
}
export const POST = GET
