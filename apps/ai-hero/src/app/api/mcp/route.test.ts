import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	createPersonalAccessToken,
	type PersonalAccessTokenScope,
} from '@/lib/personal-access-tokens'
import { drovrReaderFixture } from '@/lib/analytics/__fixtures__/newsletter-engaged-readers'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { GET as analyticsGET } from '../analytics/route'
import {
	GET as discoverHTTP,
	POST as readHTTP,
} from '../capabilities/[[...path]]/route'
import { authorizer, required } from './policy'
import { mounts, select, plan } from './plan'
import { GET, POST } from './route'

const mocks = vi.hoisted(() => ({
	token: vi.fn(),
	query: vi.fn(),
	products: vi.fn(),
	resources: vi.fn(),
	execute: vi.fn(),
	fetch: vi.fn(),
	env: { PERSONAL_ACCESS_TOKEN_SECRET: 'fixture-only' },
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			personalAccessToken: { findFirst: mocks.token },
			products: { findMany: mocks.products },
			contentResource: { findMany: mocks.resources },
		},
		update: () => ({ set: () => ({ where: async () => undefined }) }),
		execute: mocks.execute,
	},
}))
vi.mock('@/env.mjs', () => ({ env: mocks.env }))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/learner-agent/oauth/client-name', () => ({
	clientNamesFor: vi.fn(),
}))
vi.mock('@/lib/analytics', async () => {
	const { catalog } = await import('@/lib/analytics/catalog')
	return { query: mocks.query, getCatalog: () => Object.values(catalog) }
})
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: () => {
		throw new Error('PAT fell through to a session')
	},
}))
vi.mock('@/lib/analytics/providers/database', () => ({
	readLearningTeamMembersUncached: vi.fn(),
}))

const both: PersonalAccessTokenScope[] = ['analytics:read', 'content:read']
const totals = { totalRevenue: 10, purchaseCount: 1, avgOrderValue: 10 }
const product = { id: 'course', name: 'Course', type: 'self-paced', status: 1 }
function issue(scopes: PersonalAccessTokenScope[] = both) {
	const { rawToken, record } = createPersonalAccessToken({
		name: 'test',
		userId: 'owner',
		scopes,
		hashSecret: mocks.env.PERSONAL_ACCESS_TOKEN_SECRET,
	})
	const row = {
		...record,
		user: {
			id: 'owner',
			name: 'Owner',
			email: 'owner@example.test',
			fields: {},
			roles: [
				{
					active: true,
					deletedAt: null,
					role: {
						id: 'admin',
						name: 'admin',
						description: null,
						active: true,
						deletedAt: null,
					},
				},
			],
		},
	}
	mocks.token.mockResolvedValue(row)
	return { rawToken, row }
}
function request(
	token: string,
	body: unknown,
	headers: Record<string, string> = {},
	method = 'POST',
) {
	return new NextRequest('https://example.test/api/mcp', {
		method,
		headers: {
			...(token && { authorization: 'Bearer ' + token }),
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			...headers,
		},
		body:
			method === 'POST'
				? typeof body === 'string'
					? body
					: JSON.stringify(body)
				: undefined,
	})
}
async function rpc(token: string, method: string, params: unknown = {}) {
	const response = await POST(
		request(token, { jsonrpc: '2.0', id: 0, method, params }),
	)
	expect(response.headers.get('cache-control')).toContain('no-store')
	return { status: response.status, body: await response.json() }
}
const call = (token: string, name: string, args: unknown = {}) =>
	rpc(token, 'tools/call', { name, arguments: args })
async function names(token: string): Promise<string[]> {
	const { body } = await rpc(token, 'tools/list')
	return body.result.tools.map((t: { name: string }) => t.name)
}

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubGlobal('fetch', mocks.fetch)
	vi.stubEnv('DROVR_AGGREGATE_KEY_ORG_AIHERO', '')
	mocks.query.mockResolvedValue({
		ok: true,
		data: { ...totals, unexpected: 'private' },
	})
	mocks.products.mockResolvedValue([
		{ ...product, fields: { muxPlaybackId: 'private' } },
	])
})
afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
})

describe('verified PAT scope boundary', () => {
	it('rejects missing, malformed, non-PAT, wrong-secret, expired and revoked credentials on every POST', async () => {
		const { rawToken, row } = issue()
		for (const bad of [
			'',
			'device',
			'aih_pat_invalid',
			rawToken + 'extra',
			rawToken + ' extra',
		]) {
			const result = await rpc(bad, 'tools/list')
			expect(result.status).toBe(401)
			expect(result.body.error.message).toContain('/api')
		}
		expect((await names(rawToken)).length).toBeGreaterThan(1)
		row.revokedAt = new Date()
		expect((await call(rawToken, 'analytics__revenue_summary')).status).toBe(
			401,
		)
		row.revokedAt = null
		row.expiresAt = new Date(0)
		expect((await rpc(rawToken, 'tools/list')).status).toBe(401)
		expect(mocks.query).not.toHaveBeenCalled()
	})
	it('never inherits admin rights or grants a view to write and chat tokens', async () => {
		const { rawToken } = issue([
			'content:publish',
			'content:write',
			'analytics:chat',
		])
		expect((await rpc(rawToken, 'initialize')).status).toBe(403)
		expect((await rpc(rawToken, 'tools/list')).status).toBe(403)
	})
	it.each(['analytics:read', 'content:read'] as const)(
		'limits discovery and dispatch for %s',
		async (scope) => {
			const { rawToken } = issue([scope])
			const tools = await names(rawToken)
			expect(await httpNames(rawToken)).toEqual(tools)
			const content = scope === 'content:read'
			expect(tools.length).toBe(content ? 6 : 41)
			expect(
				tools.every((name) =>
					content ? /^cms__/.test(name) : /^(analytics|drovr)__/.test(name),
				),
			).toBe(true)
			for (const name of [
				content ? 'analytics__revenue_summary' : 'cms__products',
				'local__product_revenue',
				...(content ? ['drovr__audience_total'] : []),
			])
				expect(
					(await call(rawToken, name, { productId: 'course' })).status,
				).toBe(403)
			expect(mocks.query).not.toHaveBeenCalled()
			expect(mocks.products).not.toHaveBeenCalled()
			expect(mocks.fetch).not.toHaveBeenCalled()
		},
	)
	it('blocks guessed, retired, canonical, PII and write names before any read', async () => {
		const { rawToken } = issue([...both, 'content:write', 'content:publish'])
		for (const name of [
			'analytics__summary',
			'analytics__purchases_recent',
			'analytics__surveys_responses',
			'analytics__attribution_checkout_receipt',
			'analytics__learning_team',
			'analytics__learning_team_members',
			'cms__publish',
			'cms__support_memory',
			'cms__mux',
			'drovr__get_contact',
			'drovr__send',
			'execute',
			'retired',
			'__proto__',
		]) {
			expect((await call(rawToken, name)).status).toBe(403)
			expect((await http(rawToken, name)).status).toBe(403)
		}
		expect(mocks.query).not.toHaveBeenCalled()
		expect(mocks.resources).not.toHaveBeenCalled()
		expect(mocks.fetch).not.toHaveBeenCalled()
	})
	it('removes the real CMS cartridge and dependent join while retaining analytics', async () => {
		const view = select({ analytics: mounts.analytics, local: mounts.local })
		for (const surface of [view.http, view.mcp]) {
			expect(surface.entries).toHaveLength(34)
			expect(
				surface.entries.every((t) => t.name.startsWith('analytics__')),
			).toBe(true)
		}
		expect(mocks.products).not.toHaveBeenCalled()
		expect(mocks.query).not.toHaveBeenCalled()
		const { rawToken } = issue()
		expect(
			(await call(rawToken, 'analytics__revenue_summary')).body.result
				.structuredContent.data,
		).toEqual(totals)
	})
})

describe('Streamable HTTP', () => {
	it('initializes, accepts notifications, pings, discovers and calls a guarded join', async () => {
		const { rawToken } = issue()
		const init = await rpc(rawToken, 'initialize', {
			protocolVersion: '2025-06-18',
			clientInfo: { name: 'test', version: '1' },
			capabilities: {},
		})
		expect(init.body).toMatchObject({
			jsonrpc: '2.0',
			id: 0,
			result: {
				protocolVersion: '2025-06-18',
				capabilities: { tools: { listChanged: false } },
			},
		})
		expect(
			(
				await POST(
					request(rawToken, {
						jsonrpc: '2.0',
						method: 'notifications/initialized',
					}),
				)
			).status,
		).toBe(202)
		expect((await rpc(rawToken, 'ping')).body.result).toEqual({})
		const tools = await names(rawToken)
		expect(tools).toHaveLength(48)
		expect(tools).toEqual(
			expect.arrayContaining([
				'cms__posts',
				'analytics__revenue_summary',
				'local__product_revenue',
				'drovr__signup_counts',
			]),
		)
		const result = await call(rawToken, 'local__product_revenue', {
			productId: 'course',
			range: '7d',
		})
		expect(result.body.result.structuredContent.data).toEqual({
			product: [product],
			range: '7d',
			revenue: totals,
		})
		expect(mocks.query).toHaveBeenCalledWith('summary', {
			productId: 'course',
			range: '7d',
		})
		expect(JSON.stringify(result.body)).not.toContain('private')
	})
	it('rejects bad transport, envelopes, methods and decoded inputs', async () => {
		const { rawToken } = issue()
		expect((await GET(request(rawToken, null, {}, 'GET'))).status).toBe(405)
		expect(
			(await POST(request(rawToken, {}, { origin: 'https://other.test' })))
				.status,
		).toBe(403)
		expect(
			(await POST(request(rawToken, {}, { 'mcp-protocol-version': 'invalid' })))
				.status,
		).toBe(400)
		expect(
			(await POST(request(rawToken, {}, { 'content-type': 'text/plain' })))
				.status,
		).toBe(415)
		expect(
			(await POST(request(rawToken, {}, { accept: 'text/html' }))).status,
		).toBe(406)
		for (const [input, code] of [
			['{', -32700],
			[{}, -32600],
		] as const)
			expect(
				(await (await POST(request(rawToken, input))).json()).error.code,
			).toBe(code)
		expect((await rpc(rawToken, 'resources/list')).body.error.code).toBe(-32601)
		for (const args of [
			{ purchaseId: 'x' },
			{ range: 'never' },
			{ productId: '' },
			{ surface: 'purchases/recent' },
		])
			expect(
				(await call(rawToken, 'analytics__revenue_summary', args)).body.error
					.code,
			).toBe(-32602)
		expect(mocks.query).not.toHaveBeenCalled()
	})
	it('keeps private draft text and drops capability-bearing and person fields', async () => {
		const { rawToken } = issue(['content:read'])
		mocks.resources.mockResolvedValue([
			{
				id: 'post',
				type: 'post',
				fields: {
					title: 'Draft',
					body: 'Body',
					state: 'draft',
					muxPlaybackId: 'excluded',
					signedUrl: 'excluded',
				},
				resources: [
					{
						resource: {
							type: 'videoResource',
							fields: { muxAssetId: 'excluded' },
						},
					},
				],
			},
		])
		const result = await call(rawToken, 'cms__posts', { slugOrId: 'post' })
		expect(
			await (await http(rawToken, 'cms__posts', { slugOrId: 'post' })).json(),
		).toEqual(result.body.result.structuredContent)
		expect(result.body.result.structuredContent.data).toEqual([
			{
				id: 'post',
				type: 'post',
				title: 'Draft',
				body: 'Body',
				state: 'draft',
				items: [],
			},
		])
		expect(JSON.stringify(result.body)).not.toContain('excluded')
	})
	it('only returns authored choice buckets, never essays or arbitrary answers', async () => {
		const { rawToken } = issue(['analytics:read'])
		mocks.resources.mockResolvedValue([
			{
				id: 'q',
				fields: { type: 'multiple-choice', choices: [{ answer: 'yes' }] },
			},
		])
		mocks.query.mockResolvedValue({
			ok: true,
			data: ['q', 'essay'].map((questionId) => ({
				questionId,
				question: 'Question',
				type: 'essay',
				responses: 2,
				uniqueRespondents: 2,
				answerDistribution: [
					{ answer: 'yes', count: 1 },
					{ answer: 'excluded', count: 1 },
				],
			})),
		})
		const result = await call(rawToken, 'analytics__surveys_questions')
		expect(
			result.body.result.structuredContent.data.map(
				(row: { answerDistribution: unknown }) => row.answerDistribution,
			),
		).toEqual([[{ answer: 'yes', count: 1 }], []])
	})
	it('distinguishes provider failures from measured zero, and does not leak errors', async () => {
		const { rawToken } = issue()
		vi.stubEnv('DROVR_API_KEY_ORG_AIHERO', 'other')
		vi.stubEnv('DROVR_API_BASE_URL', 'https://drovr.test')
		const failure = await call(rawToken, 'drovr__audience_total')
		expect(failure.body.result).toMatchObject({
			isError: true,
			structuredContent: { error: { code: 'unavailable' } },
		})
		expect(mocks.fetch).not.toHaveBeenCalled()
		vi.stubEnv('DROVR_AGGREGATE_KEY_ORG_AIHERO', 'drovr_ag_fixture')
		mocks.fetch.mockRejectedValueOnce(
			new DOMException('excluded', 'TimeoutError'),
		)
		const timeout = await call(rawToken, 'drovr__audience_total')
		expect(timeout.body.result.structuredContent.error.code).toBe('unavailable')
		expect(JSON.stringify(timeout.body)).not.toContain('excluded')
		mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 403 }))
		expect(
			(await call(rawToken, 'drovr__audience_total')).body.result
				.structuredContent.error.code,
		).toBe('refused')
		for (const tenantId of ['wrong', 'org-aihero']) {
			mocks.fetch.mockResolvedValueOnce(
				Response.json({
					tenantId,
					total: 0,
					asOf: '2026-01-01T00:00:00Z',
					contact: 'excluded',
				}),
			)
			const { body } = await call(rawToken, 'drovr__audience_total')
			if (tenantId === 'wrong') expect(body.result.isError).toBe(true)
			else
				expect(body.result.structuredContent.data).toEqual({
					total: 0,
					asOf: '2026-01-01T00:00:00Z',
				})
		}
		expect(
			(await call(rawToken, 'analytics__revenue_summary')).body.result
				.structuredContent.data,
		).toEqual(totals)
		expect(
			(await call(rawToken, 'cms__products')).body.result.structuredContent
				.data,
		).toEqual([product])
	})
})

describe('aggregate boundaries', () => {
	it('projects country and PPP amounts without suppressing a single purchase', async () => {
		const { rawToken } = issue(['analytics:read'])
		mocks.execute.mockResolvedValue([
			[
				{
					country: 'DE',
					count: 1,
					revenue: '10.25',
					pppCount: '1',
					pppRevenue: '10.25',
					userId: 'excluded',
				},
			],
		])
		const result = await call(rawToken, 'analytics__revenue_countries', {
			range: '30d',
			productId: 'course',
		})
		expect(result.body.result.structuredContent.data).toEqual([
			{
				country: 'DE',
				count: 1,
				revenue: 10.25,
				pppCount: 1,
				pppRevenue: 10.25,
			},
		])
	})
	it('never enters the reporting path that uses a wider credential', async () => {
		const { rawToken } = issue()
		vi.stubEnv('AIH_REPORTING_OFF_KIT_ENABLED', 'true')
		for (const name of [
			'analytics__email_campaigns',
			'analytics__email_campaigns_strict',
		]) {
			expect(
				(await call(rawToken, name)).body.result.structuredContent.error.code,
			).toBe('unavailable')
		}
		expect(mocks.query).not.toHaveBeenCalled()
		expect(mocks.fetch).not.toHaveBeenCalled()
	})
	it('does not leak provider error strings, arbitrary response fields or query parameters', async () => {
		const { rawToken } = issue()
		mocks.query.mockResolvedValueOnce({
			ok: false,
			error: { message: 'excluded' },
		})
		const result = await call(rawToken, 'analytics__traffic')
		expect(result.body.result.isError).toBe(true)
		expect(JSON.stringify(result.body)).not.toContain('excluded')
		mocks.query.mockResolvedValueOnce({
			ok: true,
			data: [
				{
					path: '/page?token=excluded',
					pageviews: 1,
					users: 1,
					avgDuration: 2,
					visitor: 'excluded',
				},
				{
					path: '/team-invoice/confirm/excluded-bearer',
					pageviews: 2,
					users: 1,
					avgDuration: 3,
				},
				{
					path: '/invoices/ch_excluded',
					pageviews: 1,
					users: 1,
					avgDuration: 1,
				},
				{
					path: '/transfer/tr_excluded',
					pageviews: 1,
					users: 1,
					avgDuration: 1,
				},
				{
					path: '/workshops/ai-sdk',
					pageviews: 5,
					users: 4,
					avgDuration: 10,
				},
			],
		})
		const pages = await call(rawToken, 'analytics__traffic_pages', {
			range: '180d',
		})
		expect(
			pages.body.result.structuredContent.data.map(
				(row: { path: string }) => row.path,
			),
		).toEqual(['(other)', '(other)', '(other)', '(other)', '/workshops/ai-sdk'])
		expect(JSON.stringify(pages.body)).not.toContain('excluded')
	})
	it('omits redeemable bulkCouponId teamIds from learning_teams', async () => {
		const { rawToken } = issue(['analytics:read'])
		mocks.query.mockResolvedValue({
			ok: true,
			data: {
				asOf: '2026-12-01T00:00:00Z',
				teams: [
					{
						teamId: 'coupon_excluded_secret',
						product: { id: 'p1', name: 'Crash Course' },
						seats: { bought: 10, redeemed: 4, unredeemed: 6 },
						members: { count: 4, signedIn: 3, neverSignedIn: 1, active7d: 2 },
						completion: { openRequiredLessons: 12, averageShare: 0.5 },
					},
				],
			},
		})
		const teams = await call(rawToken, 'analytics__learning_teams')
		expect(teams.body.result.structuredContent.data.teams).toEqual([
			{
				product: { id: 'p1', name: 'Crash Course' },
				seats: { bought: 10, redeemed: 4, unredeemed: 6 },
				members: { count: 4, signedIn: 3, neverSignedIn: 1, active7d: 2 },
				completion: { openRequiredLessons: 12, averageShare: 0.5 },
			},
		])
		expect(JSON.stringify(teams.body)).not.toContain('excluded')
		await parity(
			rawToken,
			'analytics__learning_teams',
			'learning/teams',
			teams.body.result.structuredContent.data,
		)
	})
	it('negotiates 2025-03-26 callers to 2025-11-25 instead of advertising batch mode', async () => {
		const { rawToken } = issue(['analytics:read'])
		const init = await rpc(rawToken, 'initialize', {
			protocolVersion: '2025-03-26',
			capabilities: {},
			clientInfo: { name: 'legacy', version: '1' },
		})
		expect(init.status).toBe(200)
		expect(init.body.result.protocolVersion).toBe('2025-11-25')
		const legacyHeader = await POST(
			request(
				rawToken,
				{ jsonrpc: '2.0', id: 1, method: 'ping' },
				{ 'MCP-Protocol-Version': '2025-03-26' },
			),
		)
		expect(legacyHeader.status).toBe(400)
	})
	it('keeps ordered question definitions without respondent or media data', async () => {
		const { rawToken } = issue(['content:read'])
		mocks.resources.mockResolvedValue([
			{
				id: 's',
				type: 'survey',
				fields: {
					title: 'Draft',
					state: 'draft',
					description: 'https://example.test/upload?X-Amz-Signature=excluded',
				},
				resources: [
					{
						resource: {
							id: 'q',
							type: 'question',
							fields: {
								question:
									'Ready? https://example.test/q.png?X-Amz-Signature=excluded',
								choices: [
									{
										answer: 'https://stream.mux.com/excluded.m3u8',
										label: 'https://example.test/a.png?token=excluded',
										image: 'excluded',
									},
								],
								responses: ['excluded'],
							},
						},
					},
					{
						resource: {
							id: 'other',
							type: 'memory',
							fields: { body: 'excluded' },
						},
					},
				],
			},
		])
		const result = await call(rawToken, 'cms__surveys', { slugOrId: 's' })
		const cms = await http(rawToken, 'cms__surveys', { slugOrId: 's' })
		expect(await cms.json()).toEqual(result.body.result.structuredContent)
		expect(result.body.result.structuredContent.data[0].items).toEqual([
			{
				id: 'q',
				type: 'question',
				question: 'Ready? [private media]',
				choices: [{ answer: '[private media]', label: '[private media]' }],
			},
		])
		expect(JSON.stringify(result.body)).not.toContain('excluded')
	})
})

describe('Drovr wire contracts', () => {
	const asOf = '2026-12-01T00:00:00Z'
	const tenantId = 'org-aihero'
	const dates = { from: '2026-11-30', to: '2026-11-30' }
	beforeEach(() => {
		vi.stubEnv('DROVR_AGGREGATE_KEY_ORG_AIHERO', 'drovr_ag_fixture')
		vi.stubEnv('DROVR_API_BASE_URL', 'https://drovr.test')
	})
	it('uses the shadow ingest origin when the API base is unset', async () => {
		vi.stubEnv('DROVR_API_BASE_URL', '')
		vi.stubEnv('DROVR_SHADOW_INGEST_URL', 'https://api.drovr.sh/events')
		const { rawToken } = issue(['analytics:read'])
		mocks.fetch.mockResolvedValueOnce(
			Response.json({ tenantId, total: 1, asOf }),
		)
		const { body } = await call(rawToken, 'drovr__audience_total')
		expect(body.result.structuredContent.data).toEqual({ total: 1, asOf })
		expect(String(mocks.fetch.mock.calls[0]![0])).toBe(
			'https://api.drovr.sh/audience-total',
		)
	})
	it.each(['', 'invalid'])(
		'refuses an unsafe Drovr base (%s) before fetching',
		async (base) => {
			vi.stubEnv('DROVR_API_BASE_URL', base)
			vi.stubEnv('DROVR_SHADOW_INGEST_URL', 'http://api.drovr.sh/events')
			const { rawToken } = issue(['analytics:read'])
			const { body } = await call(rawToken, 'drovr__newsletter_signups', {
				range: '7d',
			})
			expect(body.result.structuredContent.error.code).toBe('unavailable')
			expect(mocks.fetch).not.toHaveBeenCalled()
		},
	)
	it('returns the same owner aggregate and rechecks revocation on the next request', async () => {
		const { rawToken, row } = issue(['analytics:read'])
		const name = 'drovr__audience_total'
		const data = { total: 1, asOf }
		for (let i = 0; i < 2; i++)
			mocks.fetch.mockResolvedValueOnce(
				Response.json({ tenantId, ...data, contact: 'excluded' }),
			)
		expect(await (await http(rawToken, name)).json()).toEqual({ data })
		expect((await call(rawToken, name)).body.result.structuredContent).toEqual({
			data,
		})
		mocks.token.mockResolvedValue({
			...row,
			user: { ...row.user, roles: [] },
		})
		expect((await http(rawToken, name)).status).toBe(403)
		expect((await call(rawToken, name)).status).toBe(403)
		expect(mocks.fetch).toHaveBeenCalledTimes(2)
	})
	it('refuses Drovr tools at the door for non-owner and revoked-admin principals before any Drovr call', async () => {
		for (const roles of [
			[],
			[
				{
					active: true,
					deletedAt: null,
					role: {
						id: 'contributor',
						name: 'contributor',
						description: null,
						active: true,
						deletedAt: null,
					},
				},
			],
			[
				{
					active: false,
					deletedAt: null,
					role: {
						id: 'admin',
						name: 'admin',
						description: null,
						active: true,
						deletedAt: null,
					},
				},
			],
		]) {
			const { rawToken, row } = issue(['analytics:read'])
			mocks.token.mockResolvedValue({
				...row,
				user: { ...row.user, roles },
			})
			const tools = await names(rawToken)
			expect(tools.length).toBe(34)
			expect(await httpNames(rawToken)).toEqual(tools)
			expect((await analytics(rawToken, 'newsletter/signups')).status).toBe(403)
			expect(tools.some((name) => name.startsWith('drovr__'))).toBe(false)
			for (const tool of [
				'drovr__audience_total',
				'drovr__engaged_readers',
				'drovr__newsletter_signups',
				'drovr__newsletter_engaged_readers',
			]) {
				expect((await call(rawToken, tool)).status).toBe(403)
				expect((await http(rawToken, tool)).status).toBe(403)
			}
		}
		expect(mocks.fetch).not.toHaveBeenCalled()
	})
	it('refuses a planted wide drovr_sk_ or unprefixed key at the mount before any fetch', async () => {
		const { rawToken } = issue(['analytics:read'])
		for (const badKey of [
			'drovr_sk_wide_secret',
			'drovr_ag_',
			'legacy_unprefixed_secret',
		]) {
			vi.stubEnv('DROVR_AGGREGATE_KEY_ORG_AIHERO', badKey)
			for (const response of [
				await http(rawToken, 'drovr__audience_total'),
				await http(rawToken, 'drovr__newsletter_signups'),
				await analytics(rawToken, 'newsletter/signups'),
			]) {
				expect(response.status).toBe(503)
				expect(await response.text()).not.toContain(badKey)
			}
			const audience = await call(rawToken, 'drovr__audience_total')
			expect(audience.body.result.isError).toBe(true)
			expect(audience.body.result.structuredContent.error.code).toBe(
				'unavailable',
			)
			expect(JSON.stringify(audience.body)).not.toContain(badKey)
			const signups = await call(rawToken, 'drovr__newsletter_signups', {
				range: '7d',
			})
			expect(signups.body.result.isError).toBe(true)
			expect(signups.body.result.structuredContent.error.code).toBe(
				'unavailable',
			)
			expect(JSON.stringify(signups.body)).not.toContain(badKey)
		}
		expect(mocks.fetch).not.toHaveBeenCalled()
	})
	it('exposes the engaged-reader report on all three owner analytics projections', async () => {
		const { rawToken } = issue(['analytics:read'])
		const surface = 'newsletter/engaged-readers'
		const tool = 'drovr__newsletter_engaged_readers'
		const args = { windows: [30] }
		const fixture = drovrReaderFixture(args.windows)
		mocks.fetch.mockImplementation(async () => Response.json(fixture))
		const discovery = await (await analytics(rawToken)).json()
		expect(discovery.surfaces).toContainEqual(expect.objectContaining({ name: surface }))
		expect(discovery.schema.surfaces[surface].supports).toEqual(['windows'])
		expect(await names(rawToken)).toContain(tool)
		expect(await httpNames(rawToken)).toContain(tool)
		const analyticsResponse = await analytics(rawToken, surface, '&windows=30')
		expect(analyticsResponse.status).toBe(200)
		const { data } = await analyticsResponse.json()
		expect(data.windows).toEqual([expect.objectContaining({ days: 30, current: expect.objectContaining({ readers: 35 }), prior: expect.objectContaining({ readers: 30, partial: false }) })])
		expect(await (await http(rawToken, tool, args)).json()).toEqual({ data })
		expect((await call(rawToken, tool, args)).body.result.structuredContent).toEqual({ data })
		expect(mocks.fetch).toHaveBeenCalledTimes(3)
		for (const [, init] of mocks.fetch.mock.calls) {
			expect(init.body).toBe('{"windows":[30]}')
			expect(init.headers.authorization).toBe('Bearer drovr_ag_fixture')
		}

		const content = issue(['content:read']).rawToken
		expect(await names(content)).not.toContain(tool)
		expect(await httpNames(content)).not.toContain(tool)
		expect((await analytics(content, surface)).status).toBe(403)
		expect((await http(content, tool)).status).toBe(403)
		expect((await call(content, tool)).status).toBe(403)
		expect(mocks.fetch).toHaveBeenCalledTimes(3)
	})

	it('returns unavailable when the existing aggregate key is refused, without using the app key', async () => {
		const { rawToken } = issue(['analytics:read'])
		vi.stubEnv('DROVR_API_KEY_ORG_AIHERO', 'different-app-fixture')
		mocks.fetch.mockImplementation(async () => Response.json({ title: 'private diagnostic' }, { status: 403 }))
		const tool = 'drovr__newsletter_engaged_readers'
		for (const response of [await analytics(rawToken, 'newsletter/engaged-readers'), await http(rawToken, tool)]) {
			expect(response.status).toBe(503)
			const body = await response.json()
			expect(body.data).toBeUndefined()
			expect(JSON.stringify(body)).not.toContain('private diagnostic')
		}
		const rpc = await call(rawToken, tool)
		expect(rpc.body.result.isError).toBe(true)
		expect(rpc.body.result.structuredContent.error.code).toBe('unavailable')
		expect(mocks.fetch).toHaveBeenCalledTimes(3)
		for (const [, init] of mocks.fetch.mock.calls)
			expect(init.headers.authorization).toBe('Bearer drovr_ag_fixture')
	})

	it.each([30, 90, 180])(
		'requests a distinct %i day count and preserves partial coverage',
		async (days) => {
			const { rawToken } = issue(['analytics:read'])
			const current = {
				status: 'known',
				readers: 1,
				partial: true,
				from: new Date(Date.parse(asOf) - days * 86400000).toISOString(),
				until: asOf,
				extra: 'excluded',
			}
			mocks.fetch.mockResolvedValueOnce(
				Response.json({
					tenantId,
					asOf,
					coverage: { status: 'unknown' },
					windows: [
						{ days, current, prior: { status: 'unknown', reason: 'excluded' } },
					],
				}),
			)
			const result = await call(rawToken, 'drovr__engaged_readers', { days })
			expect(result.body.result.structuredContent.data.current).toMatchObject({
				readers: 1,
				partial: true,
			})
			expect(JSON.stringify(result.body)).not.toContain('excluded')
			const [url, init] = mocks.fetch.mock.calls[0]!
			expect(String(url)).toBe('https://drovr.test/engaged_readers')
			expect(init.method).toBe('POST')
			expect(JSON.parse(init.body)).toEqual({ windows: [days] })
			expect(init.redirect).toBe('error')
			expect(init.signal).toBeInstanceOf(AbortSignal)
		},
	)
	it('returns known engaged reader coverage without a bound and strips provider text', async () => {
		const { rawToken } = issue(['analytics:read'])
		const coverageStart = '2026-09-25T17:13:26.030Z'
		const current = {
			status: 'known',
			readers: 1,
			partial: false,
			from: '2026-11-01T00:00:00Z',
			until: asOf,
		}
		mocks.fetch.mockResolvedValueOnce(
			Response.json({
				tenantId,
				asOf,
				coverage: { status: 'known', asOf, coverageStart, source: 'excluded' },
				windows: [{ days: 30, current, prior: { status: 'unknown' } }],
			}),
		)
		const result = await call(rawToken, 'drovr__engaged_readers', { days: 30 })
		expect(result.body.result.structuredContent.data.coverage).toEqual({
			status: 'known',
			coverageStart,
		})
		expect(JSON.stringify(result.body)).not.toContain('excluded')
	})
	it('validates dates and tenant before returning daily signup and DOI counts', async () => {
		const { rawToken } = issue()
		const day = {
			day: dates.from,
			complete: true,
			subscribed: { total: 1, bySource: { site: 1 } },
			confirmed: 0,
			unsubscribed: 0,
		}
		mocks.fetch.mockResolvedValueOnce(
			Response.json({
				tenantId,
				asOf,
				...dates,
				days: [{ ...day, extra: 'excluded' }],
			}),
		)
		const result = await call(rawToken, 'drovr__signup_counts', dates)
		expect(result.body.result.structuredContent.data.days).toEqual([day])
		expect(String(mocks.fetch.mock.calls[0]![0])).toBe(
			'https://drovr.test/signup-counts?from=2026-11-30&to=2026-11-30',
		)
		mocks.fetch.mockResolvedValueOnce(
			Response.json({
				tenantId,
				asOf,
				...dates,
				days: [{ ...day, day: '2026-11-29' }],
			}),
		)
		expect(
			(await call(rawToken, 'drovr__signup_counts', dates)).body.result.isError,
		).toBe(true)
		expect(
			(
				await call(rawToken, 'drovr__signup_counts', {
					...dates,
					from: '2026-01-01',
				})
			).body.error.code,
		).toBe(-32602)
		expect(mocks.fetch).toHaveBeenCalledTimes(2)
	})
	it('reads only aggregate newsletter endpoints and rejects empty evidence', async () => {
		const { rawToken } = issue()
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			vi.setSystemTime(new Date(asOf))
			mocks.fetch.mockResolvedValueOnce(
				Response.json({
					tenantId,
					asOf,
					from: '2026-11-25',
					to: '2026-12-01',
					days: [],
				}),
			)
			const result = await call(rawToken, 'drovr__newsletter_signups', {
				range: '7d',
			})
			expect(result.body.result.structuredContent.error.code).toBe(
				'unavailable',
			)
			expect(String(mocks.fetch.mock.calls[0]![0])).toBe(
				'https://drovr.test/signup-counts?from=2026-11-25&to=2026-12-01',
			)
		} finally {
			vi.useRealTimers()
		}
	})
	it('keeps broadcast counts and discards provider links and diagnostic text', async () => {
		const { rawToken } = issue()
		const unknown = {
			status: 'unknown',
			asOf: null,
			source: 'excluded',
			reason: 'excluded',
		}
		const row = {
			broadcastId: 'send',
			status: 'known',
			mail: unknown,
			delivery: unknown,
			opens: unknown,
			unsubscribes: unknown,
			clicks: {
				status: 'known',
				asOf,
				source: 'excluded',
				people: 1,
				clicks: 2,
				links: [{ label: 'excluded', version: '1', people: 1, clicks: 2 }],
			},
			rates: {
				basis: 'sent',
				denominator: null,
				openRate: null,
				anyOpenRate: null,
				clickRate: null,
				clickToOpenRate: null,
			},
		}
		mocks.fetch.mockResolvedValueOnce(
			Response.json({ tenantId, asOf, broadcasts: [row] }),
		)
		const timeout = vi.spyOn(AbortSignal, 'timeout')
		const result = await call(rawToken, 'drovr__broadcast_engagement', {
			broadcastIds: ['send'],
		})
		expect(timeout).toHaveBeenCalledWith(20000)
		timeout.mockRestore()
		expect(
			result.body.result.structuredContent.data.broadcasts[0].clicks,
		).toEqual({ people: 1, clicks: 2 })
		expect(JSON.stringify(result.body)).not.toContain('excluded')
		expect(String(mocks.fetch.mock.calls[0]![0])).toBe(
			'https://drovr.test/broadcast_engagement',
		)
	})
	it('pins the journey and refuses arbitrary endpoints and mismatched ranges', async () => {
		const { rawToken } = issue()
		const payload = {
			journey: 'crash-course-evergreen-offer',
			anchor: 'coupon.issued',
			...dates,
			days: [],
		}
		mocks.fetch.mockResolvedValueOnce(Response.json(payload))
		const result = await call(rawToken, 'drovr__journey_funnel', dates)
		expect(result.body.result.structuredContent.data).toEqual(payload)
		expect(String(mocks.fetch.mock.calls[0]![0])).toBe(
			'https://drovr.test/journey-funnel?from=2026-11-30&to=2026-11-30&journey=crash-course-evergreen-offer',
		)
		expect(
			(
				await call(rawToken, 'drovr__journey_funnel', {
					...dates,
					path: '/get_contact',
				})
			).body.error.code,
		).toBe(-32602)
		mocks.fetch.mockResolvedValueOnce(
			Response.json({ ...payload, to: '2026-12-01' }),
		)
		expect(
			(await call(rawToken, 'drovr__journey_funnel', dates)).body.result
				.isError,
		).toBe(true)
	})
})

function apiRequest(token: string, path: string, body?: unknown) {
	return new NextRequest('https://example.test/api/' + path, {
		method: body === undefined ? 'GET' : 'POST',
		headers: {
			authorization: 'Bearer ' + token,
			'content-type': 'application/json',
		},
		body: JSON.stringify(body),
	})
}
const http = (token: string, name: string, args: unknown = {}) =>
	readHTTP(apiRequest(token, 'capabilities/' + name, args))
const analytics = (token: string, surface = '', params = '') =>
	analyticsGET(apiRequest(token, 'analytics?surface=' + surface + params))
async function httpNames(token: string) {
	const response = await discoverHTTP(apiRequest(token, 'capabilities'))
	expect(response.status).toBe(200)
	expect(response.headers.get('cache-control')).toContain('no-store')
	return (await response.json()).capabilities.map(
		(entry: { name: string }) => entry.name,
	)
}
async function parity(
	token: string,
	name: string,
	surface: string,
	expected: unknown,
) {
	for (const response of [
		await http(token, name),
		await analytics(token, surface),
	]) {
		expect(response.status).toBe(200)
		expect(response.headers.get('cache-control')).toContain('no-store')
		expect((await response.json()).data).toEqual(expected)
	}
}

describe('one plan for HTTP and MCP', () => {
	it('round trips through the official Streamable HTTP client', async () => {
		const { rawToken } = issue()
		const client = new Client({ name: 'test', version: '1.0' })
		const url = new URL('https://example.test/api/mcp')
		const transport = new StreamableHTTPClientTransport(url, {
			requestInit: { headers: { authorization: 'Bearer ' + rawToken } },
			fetch: async (input, init) => {
				const req = new NextRequest(new Request(input, init))
				return req.method === 'GET' ? GET(req) : POST(req)
			},
		})
		try {
			await client.connect(transport)
			const { tools } = await client.listTools()
			expect(tools.map((t) => t.name)).toEqual(await httpNames(rawToken))
			expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true)
			const result = await client.callTool({
				name: 'analytics__revenue_summary',
				arguments: { range: '7d' },
			})
			expect(result.structuredContent).toEqual({ data: totals })
		} finally {
			await client.close()
		}
	})
	it('checks the original decoded source actions again on both projections', async () => {
		const { rawToken } = issue()
		const guard = vi.spyOn(authorizer, 'authorize')
		const args = { productId: 'course' }
		const direct = await http(rawToken, 'local__product_revenue', args)
		expect(direct.status).toBe(200)
		const mcp = await call(rawToken, 'local__product_revenue', args)
		expect(await direct.json()).toEqual(mcp.body.result.structuredContent)
		for (const surface of ['http', 'mcp']) {
			expect(
				guard.mock.calls
					.filter(([r]) => r.surface === surface)
					.map(([r]) => r.action),
			).toEqual([
				'aihero:local:product_revenue',
				'aihero:cms:products',
				'aihero:analytics:summary',
			])
			expect(guard).toHaveBeenCalledWith(
				expect.objectContaining({
					capabilityName: 'summary',
					surface,
					input: { range: '30d', productId: 'course' },
				}),
			)
		}
	})
	it('retiring either source removes its join on both surfaces', () => {
		const { local, cms, analytics } = mounts
		for (const view of [select({ local, cms }), select({ local, analytics })]) {
			for (const surface of [view.http, view.mcp])
				expect(
					surface.entries.some((e) => e.name === 'local__product_revenue'),
				).toBe(false)
		}
		expect(plan.mcp.entries).toHaveLength(48)
		for (const entry of plan.http.entries) {
			expect(entry.route.path).toBe('/api/capabilities/' + entry.name)
			expect(
				plan.mcp.entries.find((e) => e.name === entry.name)?.capability,
			).toBe(entry.capability)
		}
	})
	it('never falls back to a session or lets a PAT reach a person-level surface', async () => {
		const { rawToken, row } = issue(['analytics:read'])
		const catalog = await (await analytics(rawToken)).json()
		expect(catalog.surfaces).toHaveLength(36)
		for (const surface of [
			'purchases/recent',
			'surveys/responses',
			'attribution/checkout-receipt',
			'learning/team',
			'learning/team-members',
			'funnel/evergreen',
		]) {
			expect(JSON.stringify(catalog)).not.toContain(surface + '"')
			expect((await analytics(rawToken, surface)).status).toBe(403)
		}
		expect((await http(rawToken, 'cms__products')).status).toBe(403)
		expect((await http(rawToken, 'local__product_revenue')).status).toBe(403)
		expect(
			(await http(rawToken, 'analytics__revenue_summary', { purchaseId: 'x' }))
				.status,
		).toBe(400)
		row.revokedAt = new Date()
		for (const token of [rawToken, rawToken + ' extra', 'aih_pat_bad']) {
			expect((await analytics(token, 'summary')).status).toBe(401)
			expect((await http(token, 'analytics__revenue_summary')).status).toBe(401)
		}
		for (const scope of [
			'content:read',
			'analytics:chat',
			'content:write',
		] as const) {
			const { rawToken } = issue([scope])
			const denied = await analytics(rawToken, 'summary')
			expect(denied.status).toBe(403)
			expect(denied.headers.get('access-control-allow-origin')).toBe('*')
			expect((await http(rawToken, 'analytics__revenue_summary')).status).toBe(
				403,
			)
		}
		const badPat = await analytics('aih_pat_invalid_secret', 'summary')
		expect(badPat.status).toBe(401)
		expect(badPat.headers.get('access-control-allow-origin')).toBe('*')
		const { rawToken: readToken } = issue(['analytics:read'])
		const forbiddenSurface = await analytics(readToken, 'purchases/recent')
		expect(forbiddenSurface.status).toBe(403)
		expect(forbiddenSurface.headers.get('access-control-allow-origin')).toBe(
			'*',
		)
		mocks.query.mockResolvedValueOnce({
			ok: false,
			error: { code: 'BOOM', message: 'excluded' },
		})
		const unavailable = await analytics(readToken, 'summary')
		expect(unavailable.status).toBe(503)
		expect(unavailable.headers.get('access-control-allow-origin')).toBe('*')
		expect(mocks.query).toHaveBeenCalledTimes(1)
		expect(mocks.products).not.toHaveBeenCalled()
	})
	it('keeps the GET envelope and query metadata with single-purchase totals', async () => {
		const { rawToken } = issue(['analytics:read'])
		mocks.query.mockResolvedValue({
			ok: true,
			data: { ...totals, buyer: 'excluded' },
			meta: { queryTimeMs: 42, truncated: true },
		})
		const response = await analytics(
			rawToken,
			'summary',
			'&range=7d&productId=course&limit=20&offset=3',
		)
		expect(await response.json()).toMatchObject({
			ok: true,
			endpoint: '/api/analytics',
			surface: 'summary',
			productId: 'course',
			range: '7d',
			offset: 3,
			data: totals,
			meta: { queryTimeMs: 42, truncated: true, totalRows: 1 },
		})
		expect(mocks.query).toHaveBeenCalledWith('summary', {
			productId: 'course',
			range: '7d',
		})
		await parity(rawToken, 'analytics__revenue_summary', 'summary', totals)
	})
	it('redacts every capability path on both transports and GET', async () => {
		const { rawToken } = issue()
		const paths = [
			'team-invoice',
			'invoices',
			'transfer',
			'confirm',
			'unsubscribe',
			'oauth',
			'api',
			'verify-login',
			'login/verify',
			'thanks/redeem',
		]
		const metrics = { pageviews: 1, users: 1, avgDuration: 1 }
		mocks.query.mockResolvedValue({
			ok: true,
			data: paths.map((path) => ({
				...metrics,
				path: '/' + path + '/excluded',
			})),
		})
		const data = paths.map(() => ({ ...metrics, path: '(other)' }))
		expect(
			(await call(rawToken, 'analytics__traffic_pages')).body.result
				.structuredContent.data,
		).toEqual(data)
		await parity(rawToken, 'analytics__traffic_pages', 'traffic/pages', data)
	})
	it('redacts signed survey prompts, choices and labels and drops essays', async () => {
		const { rawToken } = issue()
		const answers = [
			'token',
			'signature',
			'x-amz-signature',
			'x-goog-signature',
			'sig',
		]
			.map((k) => 'https://media.test/x?' + k + '=excluded')
			.concat('https://stream.mux.com/excluded')
		const fields = {
			type: 'multiple-choice',
			question: answers.join(' '),
			choices: answers.map((answer) => ({ answer, label: answer })),
		}
		const question = { id: 'q', type: 'question', fields }
		mocks.resources.mockResolvedValue([question])
		const row = {
			questionId: 'q',
			question: fields.question,
			type: 'multiple-choice',
			responses: 7,
			uniqueRespondents: 7,
			answerDistribution: [...answers, 'private essay'].map((answer) => ({
				answer,
				count: 1,
			})),
		}
		mocks.query.mockResolvedValue({ ok: true, data: [row] })
		const expected = [
			{
				...row,
				question: answers.map(() => '[private media]').join(' '),
				answerDistribution: answers.map(() => ({
					answer: '[private media]',
					count: 1,
				})),
			},
		]
		expect(
			(await call(rawToken, 'analytics__surveys_questions')).body.result
				.structuredContent.data,
		).toEqual(expected)
		await parity(
			rawToken,
			'analytics__surveys_questions',
			'surveys/questions',
			expected,
		)
		mocks.resources.mockResolvedValue([
			{
				id: 's',
				type: 'survey',
				fields: {},
				resources: [{ resource: question }],
			},
		])
		const args = { slugOrId: 's' }
		const cms = (await call(rawToken, 'cms__surveys', args)).body.result
			.structuredContent
		expect(cms.data[0].items[0].choices).toEqual(
			answers.map(() => ({
				answer: '[private media]',
				label: '[private media]',
			})),
		)
		expect(await (await http(rawToken, 'cms__surveys', args)).json()).toEqual(
			cms,
		)
		expect(JSON.stringify(cms)).not.toContain('excluded')
	})
})

describe('fail-closed selection', () => {
	it.each(['person-read', 'write', undefined])(
		'rejects unclassified or unsafe owner actions (%s)',
		(tier) => {
			const source = plan.http.entries[0]!
			const contract = source.capability.contract
			expect(() =>
				required({
					name: source.name,
					capability: {
						contract: {
							...contract,
							annotations: {
								...contract.annotations,
								readOnly: tier !== 'write',
							},
							authorization:
								tier === undefined
									? undefined
									: { ...contract.authorization, action: tier },
						},
					},
				}),
			).toThrow(/Unclassified/)
		},
	)
	it('rejects excess input on zero-argument tools without touching providers', async () => {
		const { rawToken } = issue()
		for (const name of ['analytics__youtube', 'drovr__audience_total']) {
			expect(
				(await call(rawToken, name, { path: '/get_contact' })).body.error.code,
			).toBe(-32602)
			for (const body of [{ path: '/get_contact' }, [], 0]) {
				expect((await http(rawToken, name, body)).status).toBe(400)
			}
		}
		expect(mocks.fetch).not.toHaveBeenCalled()
		expect(mocks.query).not.toHaveBeenCalled()
	})
	it('isolates overlapping owner and content requests in a shared runtime', async () => {
		const owner = issue(['analytics:read'])
		const content = issue(['content:read'])
		mocks.token
			.mockResolvedValueOnce(owner.row)
			.mockResolvedValueOnce(content.row)
		const [ownerTools, contentTools] = await Promise.all([
			names(owner.rawToken),
			names(content.rawToken),
		])
		expect(ownerTools).toHaveLength(41)
		expect(contentTools).toHaveLength(6)
		expect(contentTools.every((name) => name.startsWith('cms__'))).toBe(true)
	})
})
