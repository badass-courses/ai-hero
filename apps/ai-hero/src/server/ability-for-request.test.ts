import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	deviceFindFirst: vi.fn(),
	clientNames: vi.fn(),
	env: {
		PERSONAL_ACCESS_TOKEN_SECRET: 'test-personal-access-token-secret' as
			| string
			| undefined,
	},
	log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
	personalAccessTokenFindFirst: vi.fn(),
	update: vi.fn(),
	updateSet: vi.fn(),
	updateWhere: vi.fn(),
}))

vi.mock('@/db', () => ({
	db: {
		query: {
			deviceAccessToken: { findFirst: mocks.deviceFindFirst },
			personalAccessToken: {
				findFirst: mocks.personalAccessTokenFindFirst,
			},
		},
		update: mocks.update,
	},
}))
vi.mock('@/env.mjs', () => ({ env: mocks.env }))
vi.mock('@/lib/learner-agent/oauth/client-name', () => ({
	clientNamesFor: mocks.clientNames,
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))

import {
	createPersonalAccessToken,
	hashPersonalAccessTokenSecret,
} from '@/lib/personal-access-tokens'
import { getUserAbilityForRequest } from '@/server/ability-for-request'
import { buildPersonalAccessTokenAbility } from '@/server/pat-scopes'

const hashSecret = 'test-personal-access-token-secret'
const user = {
	id: 'user_admin',
	email: 'admin@example.com',
	name: 'Admin',
	role: 'admin',
	fields: {},
	roles: [
		{
			active: true,
			deletedAt: null,
			role: {
				id: 'role_admin',
				name: 'admin',
				description: null,
				active: true,
				deletedAt: null,
			},
		},
	],
}

const formerAdmin = {
	...user,
	roles: user.roles.map((assignment) => ({
		...assignment,
		role: { ...assignment.role, deletedAt: new Date('2025-06-01T00:00:00Z') },
	})),
}

function request(token?: string) {
	return new NextRequest('http://localhost:3000/api/posts', {
		headers: token ? { Authorization: `Bearer ${token}` } : undefined,
	})
}

function personalAccessTokenFixture() {
	const created = createPersonalAccessToken({
		id: 'pat_1',
		userId: user.id,
		name: 'Content reader',
		scopes: ['content:read'],
		hashSecret,
		publicId: 'public123456789',
		secret: 'secret456789',
	})

	return {
		rawToken: created.rawToken,
		row: { ...created.record, user },
	}
}

describe('getUserAbilityForRequest', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.env.PERSONAL_ACCESS_TOKEN_SECRET = hashSecret
		mocks.deviceFindFirst.mockResolvedValue(null)
		mocks.clientNames.mockResolvedValue(
			new Map([['device-token', 'aihero-cli']]),
		)
		mocks.personalAccessTokenFindFirst.mockResolvedValue(null)
		mocks.update.mockReturnValue({ set: mocks.updateSet })
		mocks.updateSet.mockReturnValue({ where: mocks.updateWhere })
		mocks.updateWhere.mockResolvedValue(undefined)
	})

	it('returns an explicit anonymous auth method without a bearer', async () => {
		const auth = await getUserAbilityForRequest(request())

		expect(auth.authMethod).toBe('anonymous')
		expect(auth.user).toBeNull()
		expect(auth.ability.cannot('read', 'Content')).toBe(true)
	})

	it('authenticates a stored PAT with commerce and existing scopes without granting analytics or admin', async () => {
		const { row, rawToken } = personalAccessTokenFixture()
		mocks.personalAccessTokenFindFirst.mockResolvedValue({
			...row,
			scopes: ['commerce:coupons:mint', 'commerce:coupons:read', 'analytics:read', 'content:read'],
		})
		const analyticsRequest = new NextRequest('http://localhost:3000/api/analytics', { headers: { authorization: `Bearer ${rawToken}` } })
		const auth = await getUserAbilityForRequest(analyticsRequest)
		expect(auth.authMethod).toBe('personal-access-token')
		expect(auth.user?.id).toBe(user.id)
		expect(auth.ability.can('read', 'Content')).toBe(true)
		expect(auth.ability.can('view', 'Analytics')).toBe(false)
		expect(auth.ability.can('manage', 'all')).toBe(false)
	})

	it('does not treat a commerce-only PAT as a generic app credential', async () => {
		const { row, rawToken } = personalAccessTokenFixture()
		mocks.personalAccessTokenFindFirst.mockResolvedValue({
			...row, scopes: ['commerce:coupons:mint', 'commerce:coupons:read'],
		})
		expect((await getUserAbilityForRequest(request(rawToken))).authMethod).toBe('anonymous')
	})

	it('builds ability from PAT scopes, not the attributed admin roles', async () => {
		const fixture = personalAccessTokenFixture()
		mocks.personalAccessTokenFindFirst.mockResolvedValue(fixture.row)

		const auth = await getUserAbilityForRequest(request(fixture.rawToken))

		expect(auth.authMethod).toBe('personal-access-token')
		expect(auth.user?.id).toBe(user.id)
		expect(auth.ability.can('read', 'Content')).toBe(true)
		expect(auth.ability.can('read_privileged', 'Content')).toBe(true)
		expect(auth.ability.cannot('create', 'Content')).toBe(true)
		expect(auth.ability.cannot('update', 'Content')).toBe(true)
		expect(auth.ability.cannot('delete', 'Content')).toBe(true)
		expect(auth.ability.cannot('manage', 'all')).toBe(true)
		expect(mocks.updateSet).toHaveBeenCalledWith({
			lastUsedAt: expect.any(Date),
		})
		expect(mocks.updateWhere).toHaveBeenCalledOnce()
		expect(mocks.log.info).toHaveBeenCalledWith(
			'auth.personal-access-token.verify',
			{
				tokenKind: 'personal-access-token',
				publicIdPrefix: 'public12',
				scopes: ['content:read'],
				outcome: 'accepted',
			},
		)
		expect(JSON.stringify(mocks.log.info.mock.calls)).not.toContain(
			fixture.rawToken,
		)
	})

	it('does not attribute a revoked admin role to a scoped PAT', async () => {
		const fixture = personalAccessTokenFixture()
		mocks.personalAccessTokenFindFirst.mockResolvedValue({
			...fixture.row,
			user: formerAdmin,
		})

		const auth = await getUserAbilityForRequest(request(fixture.rawToken))
		expect(auth.authMethod).toBe('personal-access-token')
		expect(auth.user?.roles).toEqual([])
		expect(auth.ability.can('manage', 'all')).toBe(false)
		expect(auth.ability.can('read', 'Content')).toBe(true)
	})

	it('accepts a write-only PAT without inheriting the owner admin role', async () => {
		const created = createPersonalAccessToken({
			id: 'pat_write',
			userId: user.id,
			name: 'Content writer',
			scopes: ['content:write'],
			hashSecret,
			publicId: 'writepublic123',
			secret: 'writesecret456',
		})
		mocks.personalAccessTokenFindFirst.mockResolvedValue({
			...created.record,
			user,
		})

		const auth = await getUserAbilityForRequest(request(created.rawToken))

		expect(auth.authMethod).toBe('personal-access-token')
		expect(auth.ability.can('create', 'ContentDraft')).toBe(true)
		expect(auth.ability.can('update', 'ContentDraft')).toBe(true)
		expect(auth.ability.cannot('create', 'Content')).toBe(true)
		expect(auth.ability.cannot('manage', 'all')).toBe(true)
	})

	it('requires the Bearer scheme for PATs without changing device-token parsing', async () => {
		const fixture = personalAccessTokenFixture()

		const auth = await getUserAbilityForRequest(
			new NextRequest('http://localhost:3000/api/posts', {
				headers: { Authorization: `Basic ${fixture.rawToken}` },
			}),
		)

		expect(auth.authMethod).toBe('anonymous')
		expect(mocks.personalAccessTokenFindFirst).not.toHaveBeenCalled()
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'auth.personal-access-token.verify',
			expect.objectContaining({ outcome: 'denied:invalid-scheme' }),
		)
	})

	it('denies and safely logs a wrong PAT secret', async () => {
		const fixture = personalAccessTokenFixture()
		mocks.personalAccessTokenFindFirst.mockResolvedValue({
			...fixture.row,
			tokenHash: hashPersonalAccessTokenSecret('different-secret', hashSecret),
		})

		const auth = await getUserAbilityForRequest(request(fixture.rawToken))

		expect(auth.authMethod).toBe('anonymous')
		expect(auth.user).toBeNull()
		expect(mocks.update).not.toHaveBeenCalled()
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'auth.personal-access-token.verify',
			expect.objectContaining({
				publicIdPrefix: 'public12',
				outcome: 'denied:wrong-hash',
			}),
		)
		expect(JSON.stringify(mocks.log.warn.mock.calls)).not.toContain(
			fixture.rawToken,
		)
	})

	it.each([
		[
			'revoked',
			{ revokedAt: new Date('2026-07-17T12:00:00.000Z') },
			'denied:revoked',
		],
		[
			'expired',
			{ expiresAt: new Date('2020-07-17T12:00:00.000Z') },
			'denied:expired',
		],
		['missing recognized scope', { scopes: [] }, 'denied:missing-scope'],
	] as const)('denies and logs %s PATs', async (_label, overrides, outcome) => {
		const fixture = personalAccessTokenFixture()
		mocks.personalAccessTokenFindFirst.mockResolvedValue({
			...fixture.row,
			...overrides,
		})

		const auth = await getUserAbilityForRequest(request(fixture.rawToken))

		expect(auth.authMethod).toBe('anonymous')
		expect(mocks.update).not.toHaveBeenCalled()
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'auth.personal-access-token.verify',
			expect.objectContaining({ outcome }),
		)
	})

	it('logs an unknown PAT without leaking its secret', async () => {
		const fixture = personalAccessTokenFixture()

		const auth = await getUserAbilityForRequest(request(fixture.rawToken))

		expect(auth.authMethod).toBe('anonymous')
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'auth.personal-access-token.verify',
			expect.objectContaining({ outcome: 'denied:malformed' }),
		)
		expect(JSON.stringify(mocks.log.warn.mock.calls)).not.toContain(
			fixture.rawToken,
		)
	})

	it('guards an undefined PAT hash secret outside production', async () => {
		const fixture = personalAccessTokenFixture()
		mocks.personalAccessTokenFindFirst.mockResolvedValue(fixture.row)
		mocks.env.PERSONAL_ACCESS_TOKEN_SECRET = undefined

		const auth = await getUserAbilityForRequest(request(fixture.rawToken))

		expect(auth.authMethod).toBe('anonymous')
		expect(mocks.update).not.toHaveBeenCalled()
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'auth.personal-access-token.verify',
			expect.objectContaining({ outcome: 'denied:missing-secret' }),
		)
	})

	it('grants explicit CLI admin scope to an admin owner', async () => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'admin:all',
			createdAt: new Date(),
			verifiedBy: user,
		})

		const auth = await getUserAbilityForRequest(request('device-token'))

		expect(auth.authMethod).toBe('device-token')
		expect(auth.user?.id).toBe(user.id)
		expect(auth.ability.can('manage', 'all')).toBe(true)
		expect(auth.ability.can('read_privileged', 'Content')).toBe(true)
		expect(mocks.personalAccessTokenFindFirst).not.toHaveBeenCalled()
	})

	it('denies an already-issued admin device token when its owner’s role is deleted', async () => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'admin:all',
			createdAt: new Date(),
			verifiedBy: formerAdmin,
		})

		const auth = await getUserAbilityForRequest(request('device-token'))
		expect(auth.authMethod).toBe('anonymous')
		expect(auth.ability.can('manage', 'all')).toBe(false)
	})

	it.each([null, '', '  '])(
		'denies legacy null/empty scopes: %s',
		async (scope) => {
			mocks.deviceFindFirst.mockResolvedValue({
				token: 'device-token',
				scope,
				createdAt: new Date(),
				verifiedBy: user,
			})
			expect(
				(await getUserAbilityForRequest(request('device-token'))).authMethod,
			).toBe('anonymous')
		},
	)

	it.each(['wrong-client', null])(
		'denies admin scope without the CLI label: %s',
		async (name) => {
			mocks.clientNames.mockResolvedValue(new Map([['device-token', name]]))
			mocks.deviceFindFirst.mockResolvedValue({
				token: 'device-token',
				scope: 'admin:all',
				createdAt: new Date(),
				verifiedBy: user,
			})
			expect(
				(await getUserAbilityForRequest(request('device-token'))).authMethod,
			).toBe('anonymous')
		},
	)

	it('denies admin scope after role removal', async () => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'admin:all',
			createdAt: new Date(),
			verifiedBy: { ...user, roles: [], role: 'user' },
		})
		expect(
			(await getUserAbilityForRequest(request('device-token'))).authMethod,
		).toBe('anonymous')
	})

	it('limits an analytics-scoped device token to analytics reads', async () => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'analytics:read',
			createdAt: new Date(),
			expiresAt: new Date(Date.now() + 60 * 60 * 1000),
			revokedAt: null,
			verifiedBy: user,
		})

		const auth = await getUserAbilityForRequest(request('device-token'))

		expect(auth.authMethod).toBe('device-token')
		expect(auth.ability.can('view', 'Analytics')).toBe(true)
		expect(auth.ability.cannot('manage', 'all')).toBe(true)
		expect(auth.ability.cannot('create', 'Content')).toBe(true)
		expect(auth.ability.cannot('update', 'Content')).toBe(true)
	})

	it('requires Bearer for scoped device credentials', async () => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'analytics:read',
			createdAt: new Date(),
			expiresAt: new Date(Date.now() + 60 * 60 * 1000),
			revokedAt: null,
			verifiedBy: user,
		})

		const auth = await getUserAbilityForRequest(
			new NextRequest('http://localhost:3000/api/posts', {
				headers: { Authorization: 'Basic device-token' },
			}),
		)

		expect(auth.authMethod).toBe('anonymous')
	})

	it('denies unknown scopes and owners who no longer have analytics permission', async () => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'unknown:scope',
			createdAt: new Date(),
			expiresAt: new Date(Date.now() + 60 * 60 * 1000),
			revokedAt: null,
			verifiedBy: user,
		})
		expect(
			(await getUserAbilityForRequest(request('device-token'))).authMethod,
		).toBe('anonymous')

		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'analytics:read',
			createdAt: new Date(),
			expiresAt: new Date(Date.now() + 60 * 60 * 1000),
			revokedAt: null,
			verifiedBy: {
				...user,
				roles: [
					{
						active: true,
						deletedAt: null,
						role: {
							id: 'role_user',
							name: 'user',
							description: null,
							active: true,
							deletedAt: null,
						},
					},
				],
			},
		})

		expect(
			(await getUserAbilityForRequest(request('device-token'))).authMethod,
		).toBe('anonymous')
	})

	it('treats a learner:read token as anonymous, even when its owner is an admin', async () => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'learner-token',
			scope: 'learner:read',
			createdAt: new Date(),
			expiresAt: new Date(Date.now() + 60 * 60 * 1000),
			revokedAt: null,
			verifiedBy: user,
		})

		const auth = await getUserAbilityForRequest(request('learner-token'))

		expect(auth.authMethod).toBe('anonymous')
		expect(auth.user).toBeFalsy()
		expect(auth.ability.cannot('manage', 'all')).toBe(true)
		expect(auth.ability.cannot('view', 'Analytics')).toBe(true)
	})

	it('accepts a future persisted expiry even when the legacy createdAt is old', async () => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'admin:all',
			createdAt: new Date(Date.now() - 180 * 24 * 60 * 60 * 1000),
			expiresAt: new Date(Date.now() + 60 * 60 * 1000),
			revokedAt: null,
			verifiedBy: user,
		})

		const auth = await getUserAbilityForRequest(request('device-token'))

		expect(auth.authMethod).toBe('device-token')
		expect(auth.user?.id).toBe(user.id)
	})

	it.each([
		['persisted expiry', { expiresAt: new Date(Date.now() - 1_000) }],
		['revocation', { revokedAt: new Date() }],
	] as const)('denies a device token with %s', async (_label, overrides) => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'admin:all',
			createdAt: new Date(),
			expiresAt: null,
			revokedAt: null,
			verifiedBy: user,
			...overrides,
		})

		const auth = await getUserAbilityForRequest(request('device-token'))

		expect(auth.authMethod).toBe('anonymous')
		expect(auth.user).toBeNull()
	})

	it('keeps the 90-day createdAt check for legacy null-expiry tokens', async () => {
		mocks.deviceFindFirst.mockResolvedValue({
			token: 'device-token',
			scope: 'admin:all',
			createdAt: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000),
			expiresAt: null,
			revokedAt: null,
			verifiedBy: user,
		})

		const auth = await getUserAbilityForRequest(request('device-token'))

		expect(auth.authMethod).toBe('anonymous')
		expect(auth.user).toBeNull()
		expect(JSON.stringify(mocks.log.warn.mock.calls)).not.toContain(
			'"token":"device-token"',
		)
	})
})

describe('personal access token scope registry', () => {
	it('keeps dormant analytics scopes from granting content or admin access', () => {
		const ability = buildPersonalAccessTokenAbility([
			'analytics:read',
			'analytics:chat',
		])

		expect(ability.cannot('read', 'Content')).toBe(true)
		expect(ability.cannot('read_privileged', 'Content')).toBe(true)
		expect(ability.cannot('manage', 'all')).toBe(true)
	})
})
