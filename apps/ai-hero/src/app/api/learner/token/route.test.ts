import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	insertValues: vi.fn(),
	findMany: vi.fn(),
	updateWhere: vi.fn(),
	updateSet: vi.fn(),
	clientNames: vi.fn(),
}))

vi.mock('@/lib/learner-agent/oauth/client-name', () => ({
	clientNamesFor: mocks.clientNames,
}))

vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock('@/db', () => ({
	db: {
		insert: () => ({ values: mocks.insertValues }),
		query: { deviceAccessToken: { findMany: mocks.findMany } },
		update: () => ({
			set: (values: unknown) => (
				mocks.updateSet(values),
				{ where: mocks.updateWhere }
			),
		}),
	},
}))
vi.mock('@/db/schema', () => ({
	deviceAccessToken: {
		token: 'token',
		userId: 'userId',
		scope: 'scope',
		revokedAt: 'revokedAt',
	},
}))

import { learnerTokenId } from '@/lib/learner-agent/identity'

import { DELETE, GET, POST } from './route'

const signedIn = (id: string | null) =>
	mocks.session.mockResolvedValue({
		session: id ? { user: { id } } : null,
		ability: {},
	})

beforeEach(() => {
	vi.clearAllMocks()
	mocks.insertValues.mockResolvedValue(undefined)
	mocks.updateWhere.mockResolvedValue(undefined)
	mocks.clientNames.mockResolvedValue(new Map())
})

describe('/api/learner/token', () => {
	it('needs a signed-in learner for every method', async () => {
		signedIn(null)
		expect((await POST()).status).toBe(401)
		expect((await GET()).status).toBe(401)
		expect(
			(
				await DELETE(
					new Request('https://aihero.test', { method: 'DELETE', body: '{}' }),
				)
			).status,
		).toBe(401)
		expect(mocks.findMany).not.toHaveBeenCalled()
		expect(mocks.insertValues).not.toHaveBeenCalled()
		expect(mocks.updateWhere).not.toHaveBeenCalled()
	})

	it('mints a learner:read token for the caller, shown once, with a 90-day expiry', async () => {
		signedIn('u1')
		const response = await POST()
		const body = await response.json()
		expect(response.headers.get('cache-control')).toBe('no-store')
		expect(mocks.insertValues).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: 'u1',
				scope: 'learner:read',
				clientName: 'learner-token',
				expiresAt: expect.any(Date),
				token: body.token,
				revokedAt: null,
			}),
		)
		expect(body.id).toBe(learnerTokenId(body.token))
		expect(new Date(body.expiresAt).getTime() - Date.now()).toBeGreaterThan(
			89 * 24 * 3600_000,
		)
	})

	it('lists the caller’s learner tokens without the raw tokens', async () => {
		signedIn('u1')
		mocks.findMany.mockResolvedValue([
			{
				token: 'raw-secret-1',
				scope: 'learner:read',
				createdAt: new Date('2026-10-01'),
				expiresAt: new Date('2099-01-01'),
				revokedAt: null,
			},
		])
		const body = await (await GET()).json()
		expect(body.tokens).toEqual([
			{
				id: learnerTokenId('raw-secret-1'),
				clientName: null,
				scope: 'learner:read',
				createdAt: '2026-10-01T00:00:00.000Z',
				expiresAt: '2099-01-01T00:00:00.000Z',
				revokedAt: null,
			},
		])
		expect(JSON.stringify(body)).not.toContain('raw-secret')
	})

	it('gives different remedies only in the signed-in owner’s learner-token list', async () => {
		signedIn('owner-fixture')
		const expiresAt = new Date(Date.now() - 1000)
		mocks.findMany.mockResolvedValue([
			{
				token: 'expired-fixture',
				scope: 'learner:read',
				expiresAt,
				revokedAt: null,
			},
			{
				token: 'revoked-fixture',
				scope: 'learner:read',
				expiresAt,
				revokedAt: new Date(),
			},
		])

		const response = await GET()
		expect(response.headers.get('cache-control')).toBe('no-store')
		const { params } = new MySqlDialect().sqlToQuery(
			mocks.findMany.mock.calls[0]?.[0].where,
		)
		expect(params).toEqual(['userId', 'owner-fixture', 'scope', 'learner:read'])
		const body = await response.json()
		expect(body.tokens).toMatchObject([
			{
				id: learnerTokenId('expired-fixture'),
				recovery: expect.stringMatching(/expired.*api\/learner.*fresh token/),
			},
			{
				id: learnerTokenId('revoked-fixture'),
				recovery: expect.stringMatching(
					/revoked and cannot be reused.*api\/learner/,
				),
			},
		])
		expect(JSON.stringify(body)).not.toMatch(/(?:expired|revoked)-fixture/)
	})

	it('names the app that signed in, when the token has a client name', async () => {
		signedIn('u1')
		mocks.findMany.mockResolvedValue([
			{
				token: 'oauth-token',
				scope: 'learner:read',
				createdAt: null,
				expiresAt: null,
				revokedAt: null,
			},
			{
				token: 'button-token',
				scope: 'learner:read',
				createdAt: null,
				expiresAt: null,
				revokedAt: null,
			},
		])
		mocks.clientNames.mockResolvedValue(
			new Map([['oauth-token', 'Claude Code']]),
		)
		const body = await (await GET()).json()
		expect(mocks.clientNames).toHaveBeenCalledWith('u1', [
			'oauth-token',
			'button-token',
		])
		expect(
			body.tokens.map(
				(token: { clientName: string | null }) => token.clientName,
			),
		).toEqual(['Claude Code', null])
		expect(JSON.stringify(body)).not.toContain('oauth-token')
	})

	it('revokes only one of the caller’s own tokens', async () => {
		signedIn('u1')
		mocks.findMany.mockResolvedValue([{ token: 'raw-secret-1' }])

		const missing = await DELETE(
			new Request('https://aihero.test', {
				method: 'DELETE',
				body: JSON.stringify({ id: learnerTokenId('someone-else') }),
			}),
		)
		expect(missing.status).toBe(404)
		expect(mocks.updateWhere).not.toHaveBeenCalled()

		const revoked = await DELETE(
			new Request('https://aihero.test', {
				method: 'DELETE',
				body: JSON.stringify({ id: learnerTokenId('raw-secret-1') }),
			}),
		)
		expect(revoked.status).toBe(200)
		expect(mocks.updateSet).toHaveBeenCalledWith({
			revokedAt: expect.any(Date),
		})
	})
})
