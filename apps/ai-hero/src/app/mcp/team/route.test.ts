import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GET as learnerHttp } from '@/app/api/learner/[capability]/route'
import * as learnerTokens from '@/app/api/learner/token/route'
import { POST as learnerMcp } from '../route'
import { DELETE, GET, OPTIONS, POST } from './route'

const mocks = vi.hoisted(() => ({
	stage: vi.fn(),
	session: vi.fn(),
	managed: vi.fn(),
	unlinked: vi.fn(),
	findFirst: vi.fn(),
	list: vi.fn(),
	read: vi.fn(),
	info: vi.fn(),
}))
vi.mock('@/lib/learner-agent/retirement.server', () => ({
	readLearnerAgentStage: mocks.stage,
}))
vi.mock('@/lib/learner-agent/ports', () => ({ learnerAgentPortsFor: vi.fn() }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/lib/team-purchases', () => ({
	getTeamPurchasesForMember: mocks.managed,
	getUnlinkedBulkPurchasesForUser: mocks.unlinked,
}))
vi.mock('@/db', () => ({
	db: { query: { deviceAccessToken: { findFirst: mocks.findFirst } } },
}))
vi.mock('@/db/schema', () => ({ deviceAccessToken: { token: 'token' } }))
vi.mock('@/server/logger', () => ({ log: { info: mocks.info, warn: vi.fn() } }))
vi.mock('@/lib/analytics/team-telemetry-query', () => ({
	listTelemetryTeams: mocks.list,
	readTeamTelemetry: mocks.read,
}))

const url = 'https://example.test/mcp/team'
const auth = 'Bearer synthetic-team-token'
const team = { teamId: 'pool', productName: 'Course' }
const report = {
	team,
	rows: [
		{
			email: 'learner@example.test',
			byModule: { intro: { completed: 1, total: 2, percent: 50 } },
		},
	],
	modules: [{ slug: 'intro' }],
}
const rpc = (method: string, params: unknown = {}, id = 1) => ({
	jsonrpc: '2.0',
	id,
	method,
	params,
})
const tool = (args: unknown) =>
	rpc('tools/call', { name: 'get_team_progress', arguments: args })
const request = (
	body: unknown,
	authorization = auth,
	extraHeaders: Record<string, string> = {},
) =>
	new Request(url, {
		method: 'POST',
		headers: {
			...(authorization ? { authorization } : {}),
			...extraHeaders,
		},
		body: JSON.stringify(body),
	})
function check(response: Response, status: number) {
	expect(response.status).toBe(status)
	expect(response.headers.get('cache-control')).toBe('private, no-store')
}
async function post(body: unknown) {
	const response = await POST(request(body))
	check(response, 200)
	return response.json()
}

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubEnv('VERCEL_ENV', 'production')
	mocks.stage.mockResolvedValue('active')
	mocks.session.mockResolvedValue({ session: { user: { id: 'manager' } } })
	mocks.managed.mockResolvedValue([{ bulkCouponId: 'pool', status: 'Valid' }])
	mocks.unlinked.mockResolvedValue([])
	mocks.findFirst.mockResolvedValue({
		userId: 'manager',
		scope: 'team:telemetry:read',
		createdAt: new Date(),
	})
	mocks.list.mockResolvedValue([team])
	mocks.read.mockResolvedValue(report)
	mocks.info.mockResolvedValue(undefined)
})
afterEach(() => {
	vi.unstubAllEnvs()
})

describe('/mcp/team', () => {
	it('hides every method on preview and advertises only POST for requests', async () => {
		for (const handler of [GET, DELETE]) {
			check(handler(), 405)
			expect(handler().headers.get('allow')).toBe('POST')
		}
		check(OPTIONS(), 204)
		expect(OPTIONS().headers.get('allow')).toBe('OPTIONS, POST')
		vi.stubEnv('VERCEL_ENV', 'preview')
		for (const handler of [GET, DELETE, OPTIONS]) check(handler(), 404)
		check(await POST(request(rpc('initialize'))), 404)
		expect(mocks.findFirst).not.toHaveBeenCalled()
	})

	it.each([
		['', {}],
		['Bearer pat_example', {}],
		['Bearer aih_pat_example', {}],
		['Bearer unknown', null],
		['Bearer learner', { scope: 'learner:read' }],
		['Bearer mixed', { scope: 'learner:read team:telemetry:read' }],
		['Bearer expired', { expiresAt: new Date(0) }],
		['Bearer revoked', { revokedAt: new Date() }],
	] as const)(
		'refuses %s even with a manager session',
		async (header, fields) => {
			mocks.findFirst.mockResolvedValue(
				fields && {
					userId: 'manager',
					scope: 'team:telemetry:read',
					...fields,
				},
			)
			const response = await POST(request(rpc('tools/list'), header))
			check(response, 401)
			expect((await response.json()).error.code).toBe(-32001)
			expect(mocks.session).not.toHaveBeenCalled()
			expect(mocks.managed).not.toHaveBeenCalled()
		},
	)

	it.each(['active', 'notice', 'retired'])(
		'keeps team credentials off %s learner surfaces',
		async (stage) => {
			mocks.stage.mockResolvedValue(stage)
			check(await learnerMcp(request(rpc('tools/list'))), 401)
			check(
				await learnerMcp(request(rpc('tools/list'), 'Bearer pat_example')),
				401,
			)
			check(
				await learnerHttp(
					new Request('https://example.test/api/learner/search', {
						headers: { authorization: auth },
					}),
					{ params: Promise.resolve({ capability: 'search' }) },
				),
				401,
			)
			for (const method of [
				learnerTokens.GET,
				learnerTokens.POST,
				learnerTokens.DELETE,
			])
				expect((await method(request({}))).status).toBe(401)
			expect(mocks.session).not.toHaveBeenCalled()
		},
	)

	it('negotiates a protocol and advertises exactly two read-only tools', async () => {
		const notification = { jsonrpc: '2.0', method: 'notifications/initialized' }
		const replies = await post([
			rpc('initialize', {
				protocolVersion: '2025-06-18',
				capabilities: {},
				clientInfo: { name: 'example-client', version: '1.0.0' },
			}),
			notification,
			rpc('ping', {}, 2),
			rpc('tools/list', {}, 3),
		])
		expect(replies).toHaveLength(3)
		expect(replies[0].result.protocolVersion).toBe('2025-06-18')
		expect(replies[1]).toEqual({ jsonrpc: '2.0', id: 2, result: {} })
		const tools = replies[2].result.tools
		expect(tools.map((item: { name: string }) => item.name)).toEqual([
			'list_managed_teams',
			'get_team_progress',
		])
		for (const item of tools)
			expect(item.annotations).toEqual({
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			})
		check(await POST(request(notification)), 202)
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('enforces MCP Origin, protocol version header, request ids and initialize params', async () => {
		const crossOrigin = await POST(
			request(rpc('ping'), auth, { origin: 'https://evil.example' }),
		)
		check(crossOrigin, 403)
		expect((await crossOrigin.json()).error.code).toBe(-32003)
		expect(mocks.findFirst).not.toHaveBeenCalled()

		const sameOrigin = await POST(
			request(rpc('ping'), auth, { origin: 'https://example.test' }),
		)
		check(sameOrigin, 200)

		const badProtocol = await POST(
			request(rpc('ping'), auth, { 'mcp-protocol-version': '2099-01-01' }),
		)
		check(badProtocol, 400)
		expect((await badProtocol.json()).error.code).toBe(-32600)

		const goodProtocol = await POST(
			request(rpc('ping'), auth, { 'mcp-protocol-version': '2025-11-25' }),
		)
		check(goodProtocol, 200)

		for (const badId of [null, 1.5, true]) {
			const reply = await post({ jsonrpc: '2.0', id: badId, method: 'ping' })
			expect(reply.error.code).toBe(-32600)
		}

		for (const badInit of [
			{},
			{ protocolVersion: '2025-11-25' },
			{ protocolVersion: '2025-11-25', capabilities: {} },
			{
				protocolVersion: '2025-11-25',
				capabilities: {},
				clientInfo: { name: 'only-name' },
			},
		]) {
			const reply = await post(rpc('initialize', badInit))
			expect(reply.error.code).toBe(-32602)
		}
	})

	it('lists teams and returns structured progress or RFC 4180 CSV with metadata-only audits', async () => {
		const list = await post(rpc('tools/call', { name: 'list_managed_teams' }))
		expect(list.result.structuredContent).toEqual({ teams: [team] })
		expect(JSON.parse(list.result.content[0].text)).toEqual({ teams: [team] })
		const json = await post(tool({ teamId: 'pool' }))
		expect(json.result.structuredContent).toEqual(report)
		expect(JSON.parse(json.result.content[0].text)).toEqual(report)
		const csv = await post(
			tool({ teamId: 'pool', format: 'csv', columnMode: 'both' }),
		)
		expect(csv.result.structuredContent).toBeUndefined()
		expect(csv.result.content[0].text).toContain(
			'module_01_intro_pct,module_01_intro_ratio\r\nlearner@example.test',
		)
		expect(csv.result.content[0].text.endsWith(',50,1/2\r\n')).toBe(true)
		expect(mocks.info.mock.calls).toEqual(
			[
				[null, 'json'],
				['pool', 'json'],
				['pool', 'csv'],
			].map(([teamId, format]) => [
				'team.telemetry.read',
				{ viewerId: 'manager', teamId, format, surface: 'mcp', rowCount: 1 },
			]),
		)
	})

	it('hides unowned teams and rechecks grants without a new token', async () => {
		const missing = await post(tool({ teamId: 'other' }))
		expect(missing.result.isError).toBe(true)
		mocks.managed.mockResolvedValue([])
		expect(await post(tool({ teamId: 'pool' }))).toEqual(missing)
		expect(mocks.read).not.toHaveBeenCalled()
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('rejects malformed calls before reading any team', async () => {
		for (const args of [
			null,
			{},
			{ teamId: ' ' },
			{ teamId: 'pool', format: 'bad' },
			{ teamId: 'pool', columnMode: 'bad' },
			{ teamId: 'pool', extra: true },
		]) {
			expect((await post(tool(args))).error.code).toBe(-32602)
		}
		check(await POST(request([])), 400)
		check(
			await POST(
				new Request(url, {
					method: 'POST',
					headers: { authorization: auth },
					body: '{',
				}),
			),
			400,
		)
		expect(mocks.read).not.toHaveBeenCalled()
	})

	it('returns safe errors for incomplete CSV, audit failures and auth outages', async () => {
		mocks.read.mockResolvedValueOnce({
			...report,
			rows: [{ ...report.rows[0], byModule: {} }],
		})
		expect(
			(await post(tool({ teamId: 'pool', format: 'csv' }))).error.code,
		).toBe(-32603)
		mocks.info.mockRejectedValueOnce(new Error('learner@example.test'))
		const reply = await post(tool({ teamId: 'pool' }))
		expect(reply.error.code).toBe(-32603)
		expect(JSON.stringify(reply)).not.toContain('@')
		mocks.findFirst.mockRejectedValueOnce(new Error('synthetic-team-token'))
		check(await POST(request(rpc('ping'))), 503)
	})
})
