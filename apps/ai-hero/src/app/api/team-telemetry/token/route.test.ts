import { createHash } from 'node:crypto'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resolvePrincipalForUserId } from '@/lib/team-telemetry/ports'
import { teamTelemetryTokenId } from '@/lib/team-telemetry/token'
import { DELETE, GET, POST } from './route'

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	managed: vi.fn(),
	unlinked: vi.fn(),
	execute: vi.fn(),
	insert: vi.fn(),
	findMany: vi.fn(),
	update: vi.fn(),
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
		insert: () => ({ values: mocks.insert }),
		query: { deviceAccessToken: { findMany: mocks.findMany } },
		update: () => ({ set: () => ({ where: mocks.update }) }),
	},
}))
vi.mock('@/db/schema', () => ({
	deviceAccessToken: {
		token: 'token',
		userId: 'userId',
		scope: 'scope',
		revokedAt: 'revokedAt',
		expiresAt: 'expiresAt',
	},
}))
vi.mock('@/server/logger', () => ({ log: { info: mocks.info } }))

const scope = 'team:telemetry:read'
const pool = { bulkCouponId: 'pool', status: 'Valid' }
const url = 'https://example.test/api/team-telemetry/token'
const request = (id?: string) =>
	new Request(url, id ? { method: 'DELETE', body: JSON.stringify({ id }) } : {})
const active = {
	token: 'fixture-token',
	createdAt: new Date(),
	expiresAt: new Date(Date.now() + 60000),
	revokedAt: null,
}
function check(response: Response, status: number) {
	expect(response.status).toBe(status)
	expect(response.headers.get('cache-control')).toBe('private, no-store')
}

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubEnv('VERCEL_ENV', 'production')
	mocks.session.mockResolvedValue({ session: { user: { id: 'manager' } } })
	mocks.managed.mockResolvedValue([pool])
	mocks.unlinked.mockResolvedValue([])
	mocks.update.mockResolvedValue({ rowsAffected: 1 })
})
afterEach(() => {
	vi.unstubAllEnvs()
})

describe('manager token lifecycle', () => {
	it.each([GET, POST, DELETE])(
		'requires only a browser session and hides previews',
		async (handler) => {
			for (const authorization of [
				'Bearer learner',
				'Bearer pat_fixture',
				'Bearer team',
				'',
			]) {
				check(
					await handler(new Request(url, { headers: { authorization } })),
					401,
				)
			}
			vi.stubEnv('VERCEL_ENV', 'preview')
			check(await handler(request()), 404)
			expect(mocks.session).not.toHaveBeenCalled()
			vi.stubEnv('VERCEL_ENV', 'production')
			mocks.session.mockResolvedValue({ session: null })
			check(await handler(request()), 401)
			expect(mocks.insert).not.toHaveBeenCalled()
			expect(mocks.findMany).not.toHaveBeenCalled()
		},
	)

	it('mints once for a manager and exposes only hashed IDs in inventory and logs', async () => {
		const start = Date.now()
		const response = await POST(request())
		check(response, 200)
		const body = await response.json()
		const id = createHash('sha256')
			.update(body.token)
			.digest('hex')
			.slice(0, 16)
		expect(body).toEqual({
			ok: true,
			token: expect.any(String),
			id,
			scope,
			expiresAt: expect.any(String),
			apiUrl: 'http://localhost:3000/api/team-telemetry',
			mcpUrl: 'http://localhost:3000/mcp/team',
		})
		const lifetime = 90 * 24 * 60 * 60 * 1000
		expect(Date.parse(body.expiresAt)).toBeGreaterThanOrEqual(start + lifetime)
		expect(Date.parse(body.expiresAt)).toBeLessThanOrEqual(
			Date.now() + lifetime,
		)
		expect(mocks.insert).toHaveBeenCalledWith({
			token: body.token,
			userId: 'manager',
			scope,
			clientName: 'team-telemetry-token',
			expiresAt: new Date(body.expiresAt),
			revokedAt: null,
		})
		expect(mocks.info.mock.calls).toEqual([
			['team_telemetry.token.minted', { userId: 'manager', tokenId: id }],
		])
		mocks.findMany.mockResolvedValue([
			{ ...active, token: body.token },
			{ ...active, expiresAt: new Date(0) },
			{ ...active, revokedAt: new Date() },
		])
		const list = await GET(request())
		check(list, 200)
		const data = await list.json()
		expect(JSON.stringify(data)).not.toContain(body.token)
		expect(data.tokens[0]).toEqual({
			id,
			scope,
			status: 'active',
			createdAt: active.createdAt.toISOString(),
			expiresAt: active.expiresAt.toISOString(),
			revokedAt: null,
		})
		expect(data.tokens[1].status).toBe('expired')
		expect(data.tokens[2].status).toBe('revoked')
		expect(
			new MySqlDialect().sqlToQuery(mocks.findMany.mock.calls[0]![0].where)
				.params,
		).toEqual(expect.arrayContaining(['manager', scope]))
	})

	it('denies seat holders and checks standalone pools before minting', async () => {
		mocks.managed.mockResolvedValue([])
		expect(await resolvePrincipalForUserId('viewer')).toEqual({
			kind: 'seat_holder',
			userId: 'viewer',
			ownTeamIds: [],
		})
		check(await POST(request()), 403)
		mocks.unlinked.mockResolvedValue([
			{ link: 'no-organization', purchase: pool },
		])
		mocks.execute
			.mockResolvedValueOnce([[]])
			.mockResolvedValueOnce([[{ teamId: 'pool' }]])
		check(await POST(request()), 403)
		expect(mocks.insert).not.toHaveBeenCalled()
		check(await POST(request()), 200)
	})

	it('only revokes an active owned token by ID, including after management ends', async () => {
		mocks.managed.mockResolvedValue([])
		const id = teamTelemetryTokenId(active.token)
		check(await DELETE(request('invalid')), 400)
		mocks.findMany
			.mockResolvedValueOnce([])
			.mockResolvedValueOnce([{ ...active, revokedAt: new Date() }])
			.mockResolvedValueOnce([{ ...active, expiresAt: new Date(0) }])
			.mockResolvedValue([active])
		for (let i = 0; i < 3; i++) check(await DELETE(request(id)), 404)
		expect(mocks.update).not.toHaveBeenCalled()
		check(await DELETE(request(id)), 200)
		expect(
			new MySqlDialect().sqlToQuery(mocks.update.mock.calls[0]![0]).params,
		).toEqual(expect.arrayContaining(['manager', scope, active.token]))
		expect(mocks.info.mock.calls).toEqual([
			['team_telemetry.token.revoked', { userId: 'manager', tokenId: id }],
		])
		mocks.update.mockResolvedValue({ rowsAffected: 0 })
		check(await DELETE(request(id)), 404)
		expect(mocks.info).toHaveBeenCalledTimes(1)
	})

	it('withholds database errors from responses and logs', async () => {
		mocks.insert.mockRejectedValue(new Error(active.token))
		const response = await POST(request())
		check(response, 503)
		expect(await response.text()).toBe('')
		expect(mocks.info).not.toHaveBeenCalled()
	})
})
