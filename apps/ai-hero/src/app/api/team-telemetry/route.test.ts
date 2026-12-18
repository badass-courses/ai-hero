import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Schema } from 'effect'
import { TeamTelemetryReport } from '@ai-hero/team-telemetry'

import {
	GET as getTeam,
	OPTIONS as reportOptions,
	PUT as reportPut,
} from './[teamId]/route'
import {
	GET as listTeams,
	OPTIONS as listOptions,
	POST as listPost,
} from './route'

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	findFirst: vi.fn(),
	managed: vi.fn(),
	unlinked: vi.fn(),
	execute: vi.fn(),
	info: vi.fn(),
}))

vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/lib/team-purchases', () => ({
	getTeamPurchasesForMember: mocks.managed,
	getUnlinkedBulkPurchasesForUser: mocks.unlinked,
}))
vi.mock('@/db', () => ({
	db: {
		execute: mocks.execute,
		query: { deviceAccessToken: { findFirst: mocks.findFirst } },
	},
}))
vi.mock('@/db/schema', () => ({ deviceAccessToken: { token: 'token' } }))
vi.mock('@/server/logger', () => ({ log: { info: mocks.info } }))

const url = 'https://example.test/api/team-telemetry'
const pool = { bulkCouponId: 'pool', status: 'Valid' }
const team = {
	teamId: 'pool',
	organizationName: 'buyer@example.test',
	productName: 'Course',
	productId: 'course',
	maxUses: 3,
	usedCount: 1,
}
const member = {
	userId: 'internal',
	name: '=SUM(1,2)',
	email: '+learner@example.test',
	signedIn: 1,
	redeemedAtMs: 1790000000000,
	lastActiveAt: '2026-11-12 01:23:45',
	lessonsCompleted: 2,
	openCompleted: 1,
	d0: 1,
	workshopsStarted: 1,
	workshopsCompleted: 0,
}
function matrix() {
	mocks.execute
		.mockResolvedValueOnce([[team]])
		.mockResolvedValueOnce([
			[
				{
					id: 'w',
					parentId: null,
					type: 'workshop',
					state: 'published',
					slug: 'intro',
					title: 'Intro',
				},
			],
		])
		.mockResolvedValueOnce([
			['a', 'b'].map((id) => ({ id, type: 'lesson', parentId: 'w' })),
		])
		.mockResolvedValueOnce([[member]])
}

function detail(teamId = 'pool', query = '', headers?: HeadersInit) {
	return getTeam(new Request(`${url}/${teamId}${query}`, { headers }), {
		params: Promise.resolve({ teamId }),
	})
}

function checkResponse(response: Response, status: number) {
	expect(response.status).toBe(status)
	expect(response.headers.get('cache-control')).toBe('private, no-store')
}

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubEnv('VERCEL_ENV', 'production')
	mocks.session.mockResolvedValue({ session: { user: { id: 'viewer' } } })
	mocks.managed.mockResolvedValue([pool])
	mocks.unlinked.mockResolvedValue([])
	mocks.info.mockResolvedValue(undefined)
})

afterEach(() => {
	vi.unstubAllEnvs()
})

describe.each<[string, (headers?: HeadersInit) => Promise<Response>]>([
	['list', (headers?: HeadersInit) => listTeams(new Request(url, { headers }))],
	['report', (headers?: HeadersInit) => detail('pool', '', headers)],
])('%s access', (_, get) => {
	it('hides previews before resolving a session', async () => {
		vi.stubEnv('VERCEL_ENV', 'preview')
		checkResponse(await get(), 404)
		expect(mocks.session).not.toHaveBeenCalled()
	})

	it('requires a signed-in user', async () => {
		mocks.session.mockResolvedValue({ session: null })
		checkResponse(await get(), 401)
		expect(mocks.managed).not.toHaveBeenCalled()
	})

	it.each([
		['Bearer learner', { scope: 'learner:read' }],
		['Bearer mixed', { scope: 'team:telemetry:read learner:read' }],
		['Bearer expired', { expiresAt: new Date(0) }],
		['Bearer revoked', { revokedAt: new Date() }],
		['Bearer pat_example', {}],
		['Bearer aih_pat_example', {}],
		['Basic other', {}],
		['', {}],
		['Bearer bad extra', {}],
	] as const)(
		'rejects %s even with a manager session',
		async (authorization, fields) => {
			mocks.findFirst.mockResolvedValue({
				userId: 'manager',
				scope: 'team:telemetry:read',
				...fields,
			})
			checkResponse(await get({ authorization }), 401)
			expect(mocks.session).not.toHaveBeenCalled()
			expect(mocks.execute).not.toHaveBeenCalled()
		},
	)
})

describe('managed teams', () => {
	it('lists only current grants and audits the count without organization names', async () => {
		mocks.managed.mockResolvedValue([
			pool,
			pool,
			{ bulkCouponId: 'old', status: 'Refunded' },
		])
		mocks.unlinked.mockResolvedValue([
			{
				link: 'no-organization',
				purchase: { bulkCouponId: 'own', status: 'Restricted' },
			},
			{
				link: 'not-a-manager',
				purchase: { bulkCouponId: 'former', status: 'Valid' },
			},
		])
		mocks.execute
			.mockResolvedValueOnce([[{ teamId: 'own' }]])
			.mockResolvedValueOnce([
				['pool', 'old', 'own', 'former', 'foreign'].map((teamId) => ({
					...team,
					teamId,
				})),
			])
		const response = await listTeams(new Request(url))
		checkResponse(response, 200)
		expect((await response.json()).teams).toEqual([
			expect.objectContaining({ teamId: 'pool', seatsUnredeemed: 2 }),
			expect.objectContaining({ teamId: 'own' }),
		])
		expect(mocks.info.mock.calls).toEqual([
			[
				'team.telemetry.read',
				{
					viewerId: 'viewer',
					surface: 'http_api',
					teamId: null,
					rowCount: 2,
					format: 'json',
				},
			],
		])
	})

	it('returns an empty list and denies full reports to seat holders', async () => {
		mocks.managed.mockResolvedValue([])
		expect(await (await listTeams(new Request(url))).json()).toEqual({
			teams: [],
		})
		checkResponse(await detail(), 404)
		expect(mocks.execute).not.toHaveBeenCalled()
	})

	it('denies a former org manager who bought an unlinked add-seat purchase on an org-owned pool', async () => {
		mocks.managed.mockResolvedValue([])
		mocks.unlinked.mockResolvedValue([
			{
				link: 'no-organization',
				purchase: { bulkCouponId: 'org-pool', status: 'Valid' },
			},
		])
		// Canonical pool check returns no organization-less pools because the
		// coupon or canonical sibling purchase belongs to an organization.
		mocks.execute.mockResolvedValueOnce([[]])
		const listed = await listTeams(new Request(url))
		checkResponse(listed, 200)
		expect(await listed.json()).toEqual({ teams: [] })

		mocks.execute.mockResolvedValueOnce([[]])
		const report = await detail('org-pool', '?format=csv')
		checkResponse(report, 404)
		expect(mocks.execute).toHaveBeenCalledTimes(2)
	})
})

describe('team report', () => {
	it('blocks cross-team requests before SQL and gives missing teams the same response', async () => {
		const foreign = await detail('other', '?format=csv')
		checkResponse(foreign, 404)
		expect(mocks.execute).not.toHaveBeenCalled()
		mocks.execute.mockResolvedValueOnce([[]])
		const missing = await detail()
		checkResponse(missing, 404)
		expect(await foreign.text()).toBe(await missing.text())
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('refuses a different pool returned by the database before reading learners', async () => {
		mocks.execute.mockResolvedValueOnce([[{ ...team, teamId: 'other' }]])
		checkResponse(await detail(), 404)
		expect(mocks.execute).toHaveBeenCalledTimes(1)
	})

	it('defaults to JSON, with open completion separate from lifetime counts', async () => {
		matrix()
		const response = await detail()
		checkResponse(response, 200)
		const report = Schema.decodeUnknownSync(TeamTelemetryReport)(
			await response.json(),
		)
		expect(report.rows[0]).toMatchObject({
			lessonsCompleted: 2,
			completionPercent: 50,
			openRequiredLessons: 2,
			lastActiveAt: '2026-11-12T01:23:45.000Z',
			byModule: { intro: { completed: 1, total: 2, percent: 50 } },
		})
		expect(mocks.info.mock.calls).toEqual([
			[
				'team.telemetry.read',
				{
					viewerId: 'viewer',
					teamId: 'pool',
					surface: 'http_api',
					format: 'json',
					rowCount: 1,
				},
			],
		])
	})

	it('handles empty workshops, duplicate slugs and missing slugs without losing columns', async () => {
		mocks.execute
			.mockResolvedValueOnce([[team]])
			.mockResolvedValueOnce([
				['intro', 'intro', null].map((slug, index) => ({
					id: 'module' + index,
					position: index,
					parentId: null,
					type: 'workshop',
					state: 'published',
					slug,
				})),
			])
			.mockResolvedValueOnce([[]])
			.mockResolvedValueOnce([
				[{ ...member, openCompleted: 0, workshopsStarted: 0 }],
			])
		const response = await detail()
		checkResponse(response, 200)
		const report = await response.json()
		expect(Object.keys(report.rows[0].byModule)).toEqual([
			'intro',
			'intro_2',
			'module2',
		])
		expect(report.rows[0].completionPercent).toBe(0)
		expect(report.rows[0].byModule.intro).toEqual({
			completed: 0,
			total: 0,
			percent: 0,
		})
	})

	it('downloads a safe attachment and logs only read metadata', async () => {
		matrix()
		const response = await detail('pool', '?format=csv&columnMode=both')
		checkResponse(response, 200)
		expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8')
		expect(response.headers.get('content-disposition')).toMatch(
			/^attachment; filename="aihero-team-progress-\d{4}-\d\d-\d\d\.csv"$/,
		)
		const body = await response.text()
		expect(body).toContain(
			`module_01_intro_pct,module_01_intro_ratio\r\n'+learner@example.test,"'=SUM(1,2)",`,
		)
		expect(body.endsWith(',2,2,50,50,1/2\r\n')).toBe(true)
		expect(mocks.info.mock.calls).toEqual([
			[
				'team.telemetry.read',
				{
					viewerId: 'viewer',
					teamId: 'pool',
					surface: 'web_csv',
					format: 'csv',
					rowCount: 1,
				},
			],
		])
	})

	it.each(['?format=xml', '?format=csv&columnMode=bad'])(
		'rejects %s before reading the team',
		async (query) => {
			checkResponse(await detail('pool', query), 400)
			expect(mocks.execute).not.toHaveBeenCalled()
		},
	)

	it('withholds the response if the audit fails', async () => {
		matrix()
		mocks.info.mockRejectedValueOnce(new Error('unavailable'))
		const response = await detail()
		checkResponse(response, 503)
		expect(await response.text()).toBe('')
	})
})

describe('scoped team credentials', () => {
	const bearer = { authorization: 'Bearer synthetic-team-token' }
	beforeEach(() => {
		mocks.findFirst.mockResolvedValue({
			userId: 'manager',
			scope: 'team:telemetry:read',
			expiresAt: new Date(Date.now() + 60000),
		})
	})

	it('rechecks the canonical pool on each use even with a valid token', async () => {
		matrix()
		checkResponse(await detail('pool', '', bearer), 200)
		expect(mocks.managed).toHaveBeenCalledWith('manager')
		mocks.managed.mockResolvedValue([])
		mocks.unlinked.mockResolvedValue([
			{ link: 'no-organization', purchase: pool },
		])
		mocks.execute.mockResolvedValue([[]])
		checkResponse(await detail('pool', '', bearer), 404)
		expect(
			await (await listTeams(new Request(url, { headers: bearer }))).json(),
		).toEqual({ teams: [] })
		expect(mocks.session).not.toHaveBeenCalled()
	})

	it('uses CLI attribution only with a bearer token and keeps bearer CSV separate from the web', async () => {
		const cli = { 'X-AI-Hero-Surface': 'cli' }
		mocks.execute.mockResolvedValueOnce([[team]])
		checkResponse(
			await listTeams(new Request(url, { headers: { ...bearer, ...cli } })),
			200,
		)
		for (const headers of [cli, bearer, { ...bearer, ...cli }]) {
			matrix()
			checkResponse(await detail('pool', '?format=csv', headers), 200)
		}
		expect(mocks.info.mock.calls.map(([, event]) => event.surface)).toEqual([
			'cli',
			'web_csv',
			'http_api',
			'cli',
		])
		expect(JSON.stringify(mocks.info.mock.calls)).not.toMatch(
			/synthetic-team-token|@/,
		)
	})

	it('keeps query errors private', async () => {
		mocks.execute.mockRejectedValue(new Error('learner@example.test'))
		const response = await detail('pool', '?format=csv', bearer)
		checkResponse(response, 503)
		expect(await response.text()).toBe('')
		expect(mocks.info).not.toHaveBeenCalled()
	})
})

it('keeps automatic method responses private and hidden on previews', () => {
	for (const method of [listOptions, reportOptions])
		checkResponse(method(), 204)
	for (const method of [reportPut, listPost]) checkResponse(method(), 405)
	vi.stubEnv('VERCEL_ENV', 'preview')
	for (const method of [listOptions, reportOptions, reportPut, listPost])
		checkResponse(method(), 404)
})
