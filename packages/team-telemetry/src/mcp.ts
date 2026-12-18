import { Effect, Schema, type Layer } from 'effect'

import { formatTeamTelemetryCsv } from './csv.js'
import { CsvColumnMode, type TelemetryPrincipal } from './domain.js'
import {
	TeamTelemetryUnavailableError,
	TelemetryAuditPort,
	TelemetryAuthPort,
	TelemetryReadPort,
} from './services.js'

const headers = { 'Cache-Control': 'private, no-store' }
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const annotations = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
}
const tools = [
	{
		name: 'list_managed_teams',
		description: 'List the teams you manage and their seat counts.',
		inputSchema: {
			type: 'object',
			properties: {},
			additionalProperties: false,
		},
		annotations,
	},
	{
		name: 'get_team_progress',
		description:
			'Read learner progress for one managed team. Includes learner names and emails.',
		inputSchema: {
			type: 'object',
			properties: {
				teamId: { type: 'string', minLength: 1 },
				format: { type: 'string', enum: ['json', 'csv'], default: 'json' },
				columnMode: {
					type: 'string',
					enum: ['percent', 'ratio', 'both'],
					default: 'percent',
				},
			},
			required: ['teamId'],
			additionalProperties: false,
		},
		annotations,
	},
]

type Id = string | number | null
const isValidRequestId = (value: unknown): value is string | number =>
	typeof value === 'string' ||
	(typeof value === 'number' && Number.isInteger(value))
const fail = (id: Id, code: number, message: string) => ({
	jsonrpc: '2.0',
	id,
	error: { code, message },
})
const ok = (id: Id, result: unknown) => ({ jsonrpc: '2.0', id, result })
const content = (text: string) => [{ type: 'text', text }]
const json = (id: Id, value: object) =>
	ok(id, {
		content: content(JSON.stringify(value)),
		structuredContent: value,
	})
const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

function callTool(
	id: Id,
	principal: TelemetryPrincipal,
	params: Record<string, unknown>,
) {
	return Effect.gen(function* () {
		const { name, arguments: args = {} } = params
		const invalid = fail(id, -32602, 'Invalid tool name or arguments')
		if (!record(args)) return invalid
		const read = yield* TelemetryReadPort
		const audit = yield* TelemetryAuditPort
		const viewerId =
			principal.kind === 'operator_admin' ? principal.actorId : principal.userId
		if (name === 'list_managed_teams') {
			if (Object.keys(args).length) return invalid
			const teams = yield* read.listTeams(principal)
			yield* audit.record({
				viewerId,
				surface: 'mcp',
				teamId: null,
				format: 'json',
				rowCount: teams.length,
			})
			return json(id, { teams })
		}
		const { teamId, format = 'json', columnMode = 'percent' } = args
		if (
			name !== 'get_team_progress' ||
			Object.keys(args).some(
				(key) => !['teamId', 'format', 'columnMode'].includes(key),
			) ||
			typeof teamId !== 'string' ||
			!teamId.trim() ||
			(format !== 'json' && format !== 'csv') ||
			!Schema.is(CsvColumnMode)(columnMode)
		)
			return invalid

		const report = yield* read.readTeam(principal, teamId)
		const result =
			format === 'json'
				? json(id, report)
				: ok(id, {
						content: content(
							yield* Effect.try({
								try: () => formatTeamTelemetryCsv(report, { columnMode }),
								catch: () => new TeamTelemetryUnavailableError(),
							}),
						),
					})
		yield* audit.record({
			viewerId,
			surface: 'mcp',
			teamId,
			format,
			rowCount: report.rows.length,
		})
		return result
	}).pipe(
		Effect.catchTag('TeamTelemetryNotFoundError', () =>
			Effect.succeed(
				ok(id, { isError: true, content: content('Team not found.') }),
			),
		),
		Effect.catchCause(() =>
			Effect.succeed(fail(id, -32603, 'Team progress unavailable')),
		),
	)
}

function isValidInitializeParams(params: Record<string, unknown>): boolean {
	if (
		typeof params.protocolVersion !== 'string' ||
		!params.protocolVersion.trim()
	)
		return false
	if (!record(params.capabilities)) return false
	if (!record(params.clientInfo)) return false
	return (
		typeof params.clientInfo.name === 'string' &&
		params.clientInfo.name.trim().length > 0 &&
		typeof params.clientInfo.version === 'string' &&
		params.clientInfo.version.trim().length > 0
	)
}

function isOriginAllowed(
	request: Request,
	allowedOrigins?: readonly string[],
): boolean {
	const origin = request.headers.get('origin')
	if (origin === null) return true
	if (allowedOrigins) return allowedOrigins.includes(origin)
	try {
		return origin === new URL(request.url).origin
	} catch {
		return false
	}
}

function message(value: unknown, principal: TelemetryPrincipal) {
	return Effect.gen(function* () {
		if (
			!record(value) ||
			value.jsonrpc !== '2.0' ||
			typeof value.method !== 'string'
		)
			return fail(null, -32600, 'Invalid request')
		const { id, method, params = {} } = value
		// Notifications, including notifications/initialized, have no response.
		if (id === undefined) return null
		if (!isValidRequestId(id)) return fail(null, -32600, 'Invalid request')
		if (!record(params)) return fail(id, -32602, 'Invalid parameters')
		switch (method) {
			case 'initialize':
				if (!isValidInitializeParams(params))
					return fail(id, -32602, 'Invalid initialize parameters')
				return ok(id, {
					protocolVersion:
						versions.find((v) => v === params.protocolVersion) ?? versions[0],
					capabilities: { tools: { listChanged: false } },
					serverInfo: { name: 'ai-hero-team-telemetry', version: '0.1.0' },
				})
			case 'ping':
				return ok(id, {})
			case 'tools/list':
				return ok(id, { tools })
			case 'tools/call':
				return yield* callTool(id, principal, params)
			default:
				return fail(id, -32601, 'Method not found')
		}
	})
}

export function handleTeamTelemetryMcp(
	request: Request,
	options: {
		ports: Layer.Layer<
			TelemetryAuthPort | TelemetryReadPort | TelemetryAuditPort
		>
		allowedOrigins?: readonly string[]
	},
) {
	return Effect.gen(function* () {
		if (!isOriginAllowed(request, options.allowedOrigins))
			return Response.json(fail(null, -32003, 'Origin not allowed'), {
				status: 403,
				headers,
			})
		const auth = yield* TelemetryAuthPort
		const principal = yield* auth.resolve()
		if (!principal)
			return Response.json(fail(null, -32001, 'Team token required'), {
				status: 401,
				headers: { ...headers, 'WWW-Authenticate': 'Bearer' },
			})
		const protocolHeader = request.headers.get('mcp-protocol-version')
		if (protocolHeader !== null && !versions.includes(protocolHeader))
			return Response.json(
				fail(null, -32600, 'Unsupported MCP-Protocol-Version'),
				{
					status: 400,
					headers,
				},
			)
		const body: unknown = yield* Effect.promise(() =>
			request.json().catch(() => undefined),
		)
		if (body === undefined)
			return Response.json(fail(null, -32700, 'Parse error'), {
				status: 400,
				headers,
			})
		const batch = Array.isArray(body)
		if (batch && !body.length)
			return Response.json(fail(null, -32600, 'Invalid request'), {
				status: 400,
				headers,
			})
		const replies = []
		for (const entry of batch ? body : [body]) {
			const reply = yield* message(entry, principal)
			if (reply) replies.push(reply)
		}
		return replies.length
			? Response.json(batch ? replies : replies[0], { headers })
			: new Response(null, { status: 202, headers })
	}).pipe(
		Effect.provide(options.ports),
		Effect.catchCause(() =>
			Effect.succeed(
				Response.json(fail(null, -32603, 'Service unavailable'), {
					status: 503,
					headers,
				}),
			),
		),
		Effect.runPromise,
	)
}
