import { Approval } from '@rat-stack/capability/approval'
import { toHttpApi } from '@rat-stack/capability/http-api'
import { MODERN_MCP_VERSION } from '@rat-stack/capability/legacy-mcp'
import { toToolkit } from '@rat-stack/capability/toolkit'
import { Context, Effect, Layer, Result, Schema as S } from 'effect'
import { McpProtocol, McpServer } from 'effect/ai'
import { HttpRouter, HttpServer } from 'effect/http'
import { HttpApiBuilder } from 'effect/http-api'
import { ReportMeta, type QueryMeta } from './reads'
import { plan, ports } from './plan'
import { allowed, Caller, policy, type Grants } from './policy'

const services = Layer.mergeAll(Approval.denyAll, policy, ports)
const api = toHttpApi('AIHero', plan.http.entries)
const http = HttpApiBuilder.layer(api.api).pipe(
	Layer.provide(api.layer),
	Layer.provide(HttpServer.layerServices),
)
const tools = toToolkit(plan.mcp.entries)
const visibility = McpServer.visibility(({ target }) =>
	Effect.map(
		Effect.serviceOption(Caller),
		(grants) => grants._tag === 'Some' && allowed(grants.value, 'mcp', target),
	),
)
const mcp = McpServer.layerHttpRequestScoped({
	name: 'ai-hero',
	version: '1.0.0',
	path: '/api/mcp',
	protocols: [McpProtocol.v2026_07_28],
	registrations: McpServer.toolkit(tools.toolkit).pipe(
		Layer.provide(visibility.layer),
		Layer.provide(tools.layer),
	),
})
const server = HttpRouter.toWebHandler(
	Layer.merge(http, mcp).pipe(Layer.provide(services)),
	{ disableLogger: true },
)
process.once('beforeExit', () => void server.dispose())

export function discover(grants: Grants) {
	return plan.http.entries
		.filter((e) => allowed(grants, 'http', e.name))
		.map(({ name, route, capability }) => ({
			name,
			...route,
			description: capability.contract.description,
			inputSchema: Object.keys(capability.contract.input.fields).length
				? {
						...S.toJsonSchemaDocument(capability.contract.input).schema,
						additionalProperties: false,
					}
				: { type: 'object', properties: {}, additionalProperties: false },
		}))
}

// Reconstruct requests with only trusted routing headers. The caller is an
// Effect service scoped to one handler invocation, never a header or session.
function dispatch(
	path: string,
	body: unknown,
	grants: Grants,
	headers: Record<string, string> = {},
	report?: (meta: QueryMeta) => void,
) {
	const context = Context.make(Caller, grants)
	return server.handler(
		new Request('https://aihero.internal' + path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body),
		}),
		report ? Context.add(context, ReportMeta, report) : context,
	)
}

export function validInput(
	surface: 'http' | 'mcp',
	name: string,
	input: unknown,
) {
	const entry = plan[surface].entries.find((e) => e.name === name)
	// An empty Effect Struct models every non-null value. The wire contract
	// requires a JSON object and must reject excess keys even on zero-arg tools.
	if (
		!entry ||
		typeof input !== 'object' ||
		input === null ||
		Array.isArray(input)
	)
		return false
	if (Object.keys(entry.capability.contract.input.fields).length === 0)
		return Object.keys(input).length === 0
	return Result.isSuccess(
		S.decodeUnknownResult(entry.capability.contract.input, {
			onExcessProperty: 'error',
		})(input),
	)
}

export async function httpRead(
	grants: Grants,
	name: string,
	input: unknown,
	report?: (meta: QueryMeta) => void,
) {
	const entry = plan.http.entries.find((e) => e.name === name)
	if (!entry || !allowed(grants, 'http', name))
		return Response.json({ code: 'forbidden' }, { status: 403 })
	if (!validInput('http', name, input))
		return Response.json({ code: 'invalid_arguments' }, { status: 400 })
	return dispatch(entry.route.path, input, grants, {}, report)
}

// Effect's 2025 transports retain process-local sessions. Bridge the two
// legacy tools methods to its stateless runtime so a Vercel cold start or
// routing to another instance never loses a session or reuses a principal.
export async function mcpRequest(
	grants: Grants,
	id: string | number,
	call?: { name: string; arguments?: Record<string, unknown> },
) {
	const method = call ? 'tools/call' : 'tools/list'
	return dispatch(
		'/api/mcp',
		{
			jsonrpc: '2.0',
			id,
			method,
			params: {
				...call,
				_meta: {
					'io.modelcontextprotocol/protocolVersion': MODERN_MCP_VERSION,
					'io.modelcontextprotocol/clientCapabilities': {},
				},
			},
		},
		grants,
		{
			accept: 'application/json, text/event-stream',
			'mcp-protocol-version': MODERN_MCP_VERSION,
			'mcp-method': method,
			...(call ? { 'mcp-name': call.name } : {}),
		},
	)
}
