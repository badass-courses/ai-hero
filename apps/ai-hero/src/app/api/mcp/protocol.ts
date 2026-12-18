import { Schema as S, Result } from 'effect'
import { allowed, type Scope } from './policy'
import { mcpRequest, validInput } from './server'
import { headers } from './auth'

const versions = ['2025-11-25', '2025-06-18']
const object = S.Record(S.String, S.Unknown)
const envelope = S.decodeUnknownResult(
	S.Struct({
		jsonrpc: S.Literal('2.0'),
		id: S.optionalKey(S.Union([S.String, S.Int])),
		method: S.String,
		params: S.optionalKey(object),
	}),
)
const initialize = S.decodeUnknownResult(
	S.Struct({
		protocolVersion: S.String,
		capabilities: object,
		clientInfo: S.Struct({ name: S.String, version: S.String }),
	}),
)
const toolCall = S.decodeUnknownResult(
	S.Struct({
		name: S.String,
		arguments: S.optionalKey(object),
	}),
)
const recovery =
	'See /api for scoped bearer token instructions. Use analytics:read or content:read.'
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
	const parsed = envelope(body)
	if (Result.isFailure(parsed))
		return error(null, -32600, 'Invalid request', 400)
	const { id, method, params } = parsed.success
	if (id === undefined) return new Response(null, { status: 202, headers })
	const result = (result: unknown) =>
		Response.json({ jsonrpc: '2.0', id, result }, { headers })
	const invalid = () => error(id, -32602, 'Invalid params')

	switch (method) {
		case 'initialize': {
			const init = initialize(params)
			if (Result.isFailure(init)) return invalid()
			const requested = init.success.protocolVersion
			return result({
				protocolVersion: versions.includes(requested) ? requested : versions[0],
				capabilities: { tools: { listChanged: false } },
				serverInfo: { name: 'ai-hero', version: '1.0.0' },
			})
		}
		case 'ping':
			return result({})
		case 'tools/list':
		case 'tools/call': {
			const call = method === 'tools/call' ? toolCall(params) : undefined
			if (call && Result.isFailure(call)) return invalid()
			if (call && !allowed(scopes, 'mcp', call.success.name))
				return error(id, -32003, recovery, 403)
			if (
				call &&
				!validInput('mcp', call.success.name, call.success.arguments ?? {})
			)
				return invalid()
			try {
				const response = await mcpRequest(scopes, id, call?.success)
				const message = await response.json()
				if (message.error?.code === -32602) return invalid()
				if (message.error || !message.result)
					return error(id, -32603, 'Tool unavailable', 503)
				if (!call) return result({ tools: message.result.tools })
				if (!message.result.isError)
					return result({
						content: message.result.content,
						structuredContent: message.result.structuredContent,
					})
				const reason = message.result.content?.[0]?.text
				const code = ['refused', 'not_found', 'invalid_arguments'].includes(
					reason,
				)
					? reason
					: 'unavailable'
				return result({
					isError: true,
					content: [{ type: 'text', text: code }],
					structuredContent: { error: { code } },
				})
			} catch {
				return error(id, -32603, 'Tool unavailable', 503)
			}
		}
		default:
			return error(id, -32601, 'Method not found')
	}
}
