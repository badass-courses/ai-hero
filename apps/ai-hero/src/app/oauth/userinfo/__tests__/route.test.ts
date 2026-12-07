import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(),
	getUser: vi.fn(),
	ownerAbility: vi.fn(),
	names: vi.fn(),
}))
vi.mock('@/db', () => ({
	db: { query: { deviceAccessToken: { findFirst: mocks.findFirst } } },
}))
vi.mock('@/db/schema', () => ({
	deviceAccessToken: { token: Symbol('device-token') },
}))
vi.mock('../get-user', () => ({ getUser: mocks.getUser }))
vi.mock('@/lib/learner-agent/oauth/client-name', () => ({
	clientNamesFor: mocks.names,
}))
vi.mock('@/server/device-token-grant', () => ({
	DEVICE_ADMIN_SCOPE: 'admin:all',
	DEVICE_CLI_CLIENT: 'aihero-cli',
	deviceOwnerAbility: mocks.ownerAbility,
}))
import { GET } from '../route'
const request = (authorization = 'Bearer device-token') =>
	new Request('http://localhost/oauth/userinfo', {
		headers: { Authorization: authorization },
	})
const row = () => ({
	userId: 'user_1',
	scope: 'learner:read',
	createdAt: new Date(),
	expiresAt: new Date(Date.now() + 60_000),
	revokedAt: null,
})
beforeEach(() => {
	vi.clearAllMocks()
	mocks.getUser.mockResolvedValue({
		id: 'user_1',
		email: 'user@example.test',
		roles: ['admin'],
		fields: { private: true },
	})
	mocks.findFirst.mockResolvedValue(row())
	mocks.names.mockResolvedValue(new Map([['device-token', 'aihero-cli']]))
	mocks.ownerAbility.mockResolvedValue({ can: () => true })
})
describe('oauth userinfo device-token policy', () => {
	it('returns selected identity fields only for learner-read', async () => {
		const response = await GET(request())
		expect(response.status).toBe(200)
		expect(response.headers.get('cache-control')).toBe('no-store')
		expect(await response.json()).toEqual({
			id: 'user_1',
			email: 'user@example.test',
		})
	})
	it('returns the same 401 contract for every refused credential', async () => {
		const missing = await GET(new Request('https://example.test/oauth/userinfo'))
		const body = await missing.text()
		expect(missing.status).toBe(401)
		expect(missing.headers.get('cache-control')).toBe('no-store')
		expect(JSON.parse(body)).toEqual({
			error: 'access_denied',
			error_description:
				'AI Hero could not authenticate this request. Reconnect the app you authorized, or run `aihero-cli auth login` if you use the AI Hero CLI.',
		})

		async function expectSameDenial(response: Response) {
			expect(response.status).toBe(missing.status)
			expect([...response.headers]).toEqual([...missing.headers])
			expect(await response.text()).toBe(body)
		}

		await expectSameDenial(await GET(request('Basic device-token')))
		await expectSameDenial(await GET(request('Bearer')))
		expect(mocks.findFirst).not.toHaveBeenCalled()

		for (const token of [
			undefined,
			{ ...row(), scope: null },
			{ ...row(), scope: '' },
			{ ...row(), scope: ' ' },
			{ ...row(), expiresAt: new Date(Date.now() - 1000) },
			{ ...row(), revokedAt: new Date() },
			{ ...row(), scope: 'analytics:read' },
			{ ...row(), scope: 'unknown' },
		]) {
			mocks.findFirst.mockResolvedValueOnce(token)
			await expectSameDenial(await GET(request()))
		}
		expect(mocks.names).not.toHaveBeenCalled()
		expect(mocks.ownerAbility).not.toHaveBeenCalled()
		expect(mocks.getUser).not.toHaveBeenCalled()
	})
	it('accepts a CLI admin and rechecks the role on every use', async () => {
		mocks.findFirst.mockResolvedValue({ ...row(), scope: 'admin:all' })
		expect((await GET(request())).status).toBe(200)
		mocks.ownerAbility.mockResolvedValue({ can: () => false })
		expect((await GET(request())).status).toBe(401)
		mocks.ownerAbility.mockResolvedValue({ can: () => true })
		mocks.names.mockResolvedValue(new Map())
		expect((await GET(request())).status).toBe(401)
	})
})
