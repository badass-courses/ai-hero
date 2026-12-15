import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	verification: vi.fn(),
	tokenFindFirst: vi.fn(),
	insertValues: vi.fn(),
	deleteWhere: vi.fn(),
	findOwner: vi.fn(),
	codeGrant: vi.fn(),
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			deviceVerifications: { findFirst: mocks.verification },
			deviceAccessToken: { findFirst: mocks.tokenFindFirst },
			users: { findFirst: mocks.findOwner },
		},
		insert: () => ({ values: mocks.insertValues }),
		delete: () => ({ where: mocks.deleteWhere }),
	},
}))
vi.mock('@/db/schema', () => ({
	users: { id: Symbol('id') },
	deviceAccessToken: { token: Symbol('token') },
	deviceVerifications: {
		deviceCode: Symbol('deviceCode'),
		verifiedByUserId: Symbol('userId'),
		verifiedAt: Symbol('verifiedAt'),
		expires: Symbol('expires'),
	},
}))
vi.mock('@/lib/learner-agent/oauth/grant', () => ({
	exchangeAuthorizationCode: mocks.codeGrant,
}))
import { mintDeviceCode } from '@/server/device-token-grant'
import { POST } from './route'

let deviceCode: string
const exchange = (fields: Record<string, string> = {}) =>
	POST(
		new Request('https://aihero.test/oauth/token', {
			method: 'POST',
			body: new URLSearchParams({ device_code: deviceCode, ...fields }),
		}),
	)
beforeEach(() => {
	vi.clearAllMocks()
	deviceCode = mintDeviceCode({
		clientName: 'learner-device',
		scope: 'learner:read',
	})!
	mocks.verification.mockImplementation(async () => ({
		deviceCode,
		verifiedAt: new Date(),
		verifiedByUserId: 'u1',
		expires: new Date(Date.now() + 60_000),
	}))
	mocks.findOwner.mockResolvedValue(adminOwner(new Date('2025-06-01T00:00:00Z')))
	mocks.insertValues.mockResolvedValue(undefined)
	mocks.deleteWhere.mockResolvedValue({ rowsAffected: 1 })
	mocks.tokenFindFirst.mockImplementation(async () => ({
		token: mocks.insertValues.mock.calls[0]?.[0]?.token,
	}))
})

function adminOwner(deletedAt: Date | null) {
	return {
		id: 'u1',
		name: 'Synthetic admin',
		email: 'admin@example.test',
		role: 'admin',
		roles: [
			{
				active: true,
				deletedAt: null,
				role: { name: 'admin', active: true, deletedAt },
			},
		],
	}
}

describe('device-code exchange', () => {
	it.each<Record<string, string>>([{}, { client_id: 'unknown' }])(
		'defaults to learner-read without a known client or scope: %j',
		async (fields) => {
			const before = Date.now()
			const response = await exchange(fields)
			expect(response.status).toBe(200)
			const inserted = mocks.insertValues.mock.calls[0]?.[0]
			expect(inserted).toMatchObject({
				userId: 'u1',
				token: expect.any(String),
				scope: 'learner:read',
				clientName: 'learner-device',
				revokedAt: null,
			})
			expect(inserted.expiresAt.getTime() - before).toBeGreaterThanOrEqual(
				90 * 24 * 3600_000,
			)
			expect(inserted.expiresAt.getTime() - before).toBeLessThan(
				90 * 24 * 3600_000 + 1000,
			)
			expect(await response.json()).toMatchObject({
				scope: 'learner:read',
				expires_in: 90 * 24 * 3600,
			})
		},
	)
	it('fails the mint if the atomic insert cannot write the client label', async () => {
		mocks.insertValues.mockRejectedValueOnce(
			new Error('INSERT token=secret missing clientName column'),
		)
		const response = await exchange()
		expect(response.status).toBe(500)
		expect(await response.text()).not.toContain('secret')
		expect(mocks.deleteWhere).toHaveBeenCalledOnce()
		expect(mocks.tokenFindFirst).not.toHaveBeenCalled()
	})

	it('claims a device code once under simultaneous token polls', async () => {
		let available = true
		mocks.deleteWhere.mockImplementation(async () => {
			const affectedRows = available ? 1 : 0
			available = false
			return { rowsAffected: affectedRows }
		})
		const responses = await Promise.all([exchange(), exchange()])
		expect(responses.map((response) => response.status).sort()).toEqual([
			200, 400,
		])
		expect(mocks.insertValues).toHaveBeenCalledOnce()
		const denied = responses.find((response) => response.status === 400)!
		expect(await denied.json()).toMatchObject({ error: 'invalid_grant' })
	})

	it('stores a repeated learner scope once', async () => {
		expect(
			(await exchange({ scope: ' learner:read learner:read ' })).status,
		).toBe(200)
		expect(mocks.insertValues.mock.calls[0]?.[0].scope).toBe('learner:read')
	})
	it.each(['admin:all', 'content:write'])(
		'cannot escalate at exchange to %s',
		async (scope) => {
			const response = await exchange({ client_id: 'aihero-cli', scope })
			expect(response.status).toBe(400)
			expect(mocks.insertValues).not.toHaveBeenCalled()
		},
	)
	it('refuses to mint admin scope after the approving role is deleted', async () => {
		deviceCode = mintDeviceCode({
			clientName: 'aihero-cli',
			scope: 'admin:all',
		})!
		const response = await exchange({
			client_id: 'aihero-cli',
			scope: 'admin:all',
		})
		expect(response.status).toBe(403)
		expect(await response.json()).toMatchObject({ error: 'access_denied' })
		expect(mocks.insertValues).not.toHaveBeenCalled()
	})
	it('mints explicit admin scope only for a still-admin approving owner', async () => {
		deviceCode = mintDeviceCode({
			clientName: 'aihero-cli',
			scope: 'admin:all',
		})!
		mocks.findOwner.mockResolvedValue(adminOwner(null))
		expect(
			(await exchange({ client_id: 'aihero-cli', scope: 'admin:all' })).status,
		).toBe(200)
		expect(mocks.insertValues.mock.calls[0]?.[0]).toMatchObject({
			scope: 'admin:all',
			clientName: 'aihero-cli',
			expiresAt: expect.any(Date),
		})
	})
	it.each(['legacy-uuid', 'aih_dev_tampered'])(
		'rejects unbound or manipulated codes: %s',
		async (device_code) => {
			const response = await exchange({ device_code })
			expect(response.status).toBe(400)
			expect(await response.json()).toMatchObject({
				error: 'invalid_grant',
				error_description:
					'Your AI Hero login expired. Run `aihero-cli auth login` (or reconnect the MCP) to sign in again.',
			})
			expect(mocks.verification).not.toHaveBeenCalled()
			expect(mocks.insertValues).not.toHaveBeenCalled()
		},
	)
	it('answers authorization_pending before approval', async () => {
		mocks.verification.mockResolvedValue({
			deviceCode,
			verifiedAt: null,
			expires: new Date(Date.now() + 60_000),
		})
		expect(await (await exchange()).json()).toMatchObject({
			error: 'authorization_pending',
		})
	})
	it('rejects expired codes even after approval', async () => {
		mocks.verification.mockResolvedValue({
			deviceCode,
			verifiedAt: new Date(),
			expires: new Date(Date.now() - 1),
		})
		const response = await exchange()
		expect(response.status).toBe(403)
		expect(await response.json()).toMatchObject({
			error: 'expired_token',
			error_description:
				'Your AI Hero login expired. Run `aihero-cli auth login` (or reconnect the MCP) to sign in again.',
		})
		expect(mocks.insertValues).not.toHaveBeenCalled()
	})
	it('routes only authorization_code to the code grant', async () => {
		mocks.codeGrant.mockResolvedValue(new Response('{}'))
		await exchange({ grant_type: 'authorization_code', code: 'c' })
		expect(mocks.codeGrant).toHaveBeenCalledOnce()
		expect(mocks.verification).not.toHaveBeenCalled()
	})
	it('keeps the explicit device grant', async () => {
		expect(
			(
				await exchange({
					grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
				})
			).status,
		).toBe(200)
	})
	it.each([
		[{ 'content-type': 'application/json' }, '{}'],
		[{}, undefined],
	] as const)('rejects non-form bodies', async (headers, body) => {
		const response = await POST(
			new Request('https://aihero.test/oauth/token', {
				method: 'POST',
				headers,
				body,
			}),
		)
		expect(response.status).toBe(400)
		expect(mocks.verification).not.toHaveBeenCalled()
	})
})
