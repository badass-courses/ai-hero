import { z } from 'zod'
import { ReadError, type composeCartridges, type Scope } from './composition'

const versions = ['2025-11-25', '2025-06-18', '2025-03-26']
const envelope = z.object({
	jsonrpc: z.literal('2.0'),
	id: z.union([z.string(), z.int()]).optional(),
	method: z.string(),
	params: z.record(z.string(), z.unknown()).optional(),
})
const initialize = z.object({
	protocolVersion: z.string(),
	capabilities: z.record(z.string(), z.unknown()),
	clientInfo: z.object({ name: z.string(), version: z.string() }),
})
const toolCall = z.object({
	name: z.string(),
	arguments: z.record(z.string(), z.unknown()).optional(),
})
const recovery =
	'See /api for scoped bearer token instructions. Use analytics:read or content:read.'
const headers = {
	'Cache-Control': 'private, no-store',
	Vary: 'Authorization, Origin',
}

function error(
	id: string | number | null,
	code: number,
	message: string,
	status = 200,
) {
	return Response.json(
		{ jsonrpc: '2.0', id, error: { code, message } },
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

// Stateless Streamable HTTP. Each POST authenticates independently. No session
// id, server-initiated messages or standalone SSE stream.
export async function handleMcp(
	request: Request,
	authenticate: () => Promise<ReadonlySet<Scope> | null>,
	plan: ReturnType<typeof composeCartridges>,
) {
	const origin = request.headers.get('origin')
	if (origin !== null && origin !== new URL(request.url).origin)
		return error(null, -32003, 'Origin forbidden', 403)
	const scopes = await authenticate().catch(() => undefined)
	if (scopes === undefined)
		return error(null, -32603, 'Authentication unavailable', 503)
	if (!scopes) return error(null, -32001, recovery, 401)
	if (!scopes.size) return error(null, -32003, recovery, 403)
	if (request.method !== 'POST')
		return new Response(null, {
			status: 405,
			headers: { ...headers, Allow: 'POST' },
		})
	const version = request.headers.get('mcp-protocol-version')
	if (version && !versions.includes(version))
		return error(null, -32600, 'Unsupported MCP protocol version', 400)
	if (
		request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
		'application/json'
	)
		return error(null, -32600, 'Expected application/json', 415)
	const accept = request.headers.get('accept')
	if (accept && !/application\/json|\*\/\*/i.test(accept))
		return error(null, -32600, 'Accept application/json', 406)

	let body: unknown
	try {
		body = await request.json()
	} catch {
		return error(null, -32700, 'Parse error', 400)
	}
	const parsed = envelope.safeParse(body)
	if (!parsed.success) return error(null, -32600, 'Invalid request', 400)
	const { id, method, params } = parsed.data
	if (id === undefined) return new Response(null, { status: 202, headers })
	const result = (result: unknown) =>
		Response.json({ jsonrpc: '2.0', id, result }, { headers })
	const invalid = () => error(id, -32602, 'Invalid params')
	const view = plan.forCaller(scopes)
	switch (method) {
		case 'initialize': {
			const init = initialize.safeParse(params)
			if (!init.success) return invalid()
			const requested = init.data.protocolVersion
			return result({
				protocolVersion: versions.includes(requested) ? requested : versions[0],
				capabilities: { tools: { listChanged: false } },
				serverInfo: { name: 'ai-hero', version: '1.0.0' },
			})
		}
		case 'ping':
			return result({})
		case 'tools/list':
			return result({ tools: view.list() })
		case 'tools/call': {
			const call = toolCall.safeParse(params)
			if (!call.success) return invalid()
			try {
				const data = await view.call(call.data.name, call.data.arguments ?? {})
				return result({
					content: [{ type: 'text', text: JSON.stringify(data) }],
					structuredContent: { data },
				})
			} catch (cause) {
				const code = cause instanceof ReadError ? cause.code : 'unavailable'
				if (code === 'forbidden') return error(id, -32003, recovery, 403)
				if (code === 'invalid_arguments') return invalid()
				return result({
					isError: true,
					content: [{ type: 'text', text: code }],
					structuredContent: { error: { code } },
				})
			}
		}
		default:
			return error(id, -32601, 'Method not found')
	}
}
