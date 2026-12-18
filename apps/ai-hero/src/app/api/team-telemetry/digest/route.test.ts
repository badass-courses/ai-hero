import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DELETE, GET, OPTIONS, PATCH, POST, PUT } from './route'

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	principal: vi.fn(),
	user: vi.fn(),
	info: vi.fn(),
	hset: vi.fn(),
	hmget: vi.fn(),
	hdel: vi.fn(),
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/server/logger', () => ({ log: { info: mocks.info } }))
vi.mock('@/lib/team-telemetry/ports', () => ({
	resolvePrincipalForUserId: mocks.principal,
}))
vi.mock('@/db', () => ({ db: { query: { users: { findFirst: mocks.user } } } }))
vi.mock('@/db/schema', () => ({ users: { id: 'id' } }))
vi.mock('@/server/redis-client', () => ({ redis: mocks }))

const url = 'https://example.test/api/team-telemetry/digest'
const hash = 'team-telemetry:weekly-digest:subscriptions:v1'
const enable = { teamId: 'pool', enabled: true }
const put = (body: unknown) =>
	PUT(new Request(url, { method: 'PUT', body: JSON.stringify(body) }))

function check(response: Response, status: number) {
	expect(response.status).toBe(status)
	expect(response.headers.get('cache-control')).toBe('private, no-store')
}

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubEnv('VERCEL_ENV', 'production')
	mocks.session.mockResolvedValue({ session: { user: { id: 'owner' } } })
	mocks.principal.mockResolvedValue({
		kind: 'team_manager',
		userId: 'owner',
		managedTeamIds: ['pool'],
	})
	mocks.user.mockResolvedValue({
		email: 'owner@example.test',
		emailVerified: new Date(),
	})
})
afterEach(() => {
	vi.unstubAllEnvs()
})

describe('weekly digest preferences', () => {
	it.each([GET, PUT])(
		'requires a session, rejects authorization headers and hides previews',
		async (handler) => {
			for (const authorization of ['', 'Bearer fixture']) {
				check(
					await handler(new Request(url, { headers: { authorization } })),
					401,
				)
			}
			vi.stubEnv('VERCEL_ENV', 'preview')
			check(await handler(new Request(url)), 404)
			expect(mocks.session).not.toHaveBeenCalled()
			vi.stubEnv('VERCEL_ENV', 'production')
			mocks.session.mockResolvedValue({ session: null })
			check(await handler(new Request(url)), 401)
			expect(mocks.principal).not.toHaveBeenCalled()
		},
	)

	it('covers options and unsupported methods with the same cache and preview policy', () => {
		check(OPTIONS(), 204)
		for (const method of [POST, PATCH, DELETE]) check(method(), 405)
		vi.stubEnv('VERCEL_ENV', 'preview')
		for (const method of [OPTIONS, POST, PATCH, DELETE]) check(method(), 404)
	})

	it('stores validated options, lists only owned fields and removes without needing email', async () => {
		const input = { ...enable, columnMode: 'both', includeBom: true }
		check(await put(input), 200)
		const raw = mocks.hset.mock.calls[0]?.[1]['pool:owner']
		const sub = JSON.parse(raw)
		expect(mocks.hset).toHaveBeenCalledWith(hash, { 'pool:owner': raw })
		expect(sub).toEqual({
			...input,
			userId: 'owner',
			updatedAt: expect.any(String),
		})
		mocks.hmget.mockResolvedValue({
			'pool:owner': { ...sub, extra: 'discard' },
			'other:owner': { ...sub, teamId: 'other' },
			'pool:other': { ...sub, userId: 'other' },
		})
		const result = await GET(new Request(url))
		check(result, 200)
		expect(mocks.hmget).toHaveBeenCalledWith(hash, 'pool:owner')
		expect(await result.json()).toEqual({ ok: true, subscriptions: [sub] })
		mocks.user.mockResolvedValue(null)
		check(await put({ ...enable, enabled: false }), 200)
		expect(mocks.hdel).toHaveBeenCalledWith(hash, 'pool:owner')
		expect(mocks.info.mock.calls).toEqual(
			['enabled', 'disabled'].map((outcome) => [
				'team_telemetry.weekly_digest.updated',
				{ viewerId: 'owner', teamId: 'pool', outcome },
			]),
		)
	})

	it('does not disclose unowned teams or seat-only pools', async () => {
		check(await put({ ...enable, teamId: 'other' }), 404)
		mocks.principal.mockResolvedValue({
			kind: 'seat_holder',
			userId: 'owner',
			ownTeamIds: ['pool'],
		})
		check(await put(enable), 404)
		check(await put({ ...enable, enabled: false }), 404)
		expect(await (await GET(new Request(url))).json()).toEqual({
			ok: true,
			subscriptions: [],
		})
		expect(mocks.hmget).not.toHaveBeenCalled()
		expect(mocks.user).not.toHaveBeenCalled()
		expect(mocks.hdel).not.toHaveBeenCalled()
	})

	it('rejects recipient overrides, malformed options and missing or unverified addresses', async () => {
		for (const extra of [
			{ to: 'other@example.test' },
			{ email: 'other@example.test' },
			{ userId: 'other' },
			{ columnMode: 'bad' },
			{ enabled: 1 },
			{ includeBom: 'yes' },
		]) {
			check(await put({ ...enable, ...extra }), 400)
		}
		for (const email of [
			null,
			'',
			'   ',
			'one@example.test,two@example.test',
		]) {
			mocks.user.mockResolvedValue({ email, emailVerified: new Date() })
			check(await put(enable), 400)
		}
		mocks.user.mockResolvedValue({
			email: 'owner@example.test',
			emailVerified: null,
		})
		check(await put(enable), 400)
		expect(mocks.hset).not.toHaveBeenCalled()
	})

	it('keeps dependency errors private', async () => {
		mocks.hmget.mockRejectedValue(new Error('private@example.test'))
		const response = await GET(new Request(url))
		check(response, 503)
		expect(await response.text()).toBe('')
	})
})
