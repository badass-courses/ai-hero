import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
	values: vi.fn(),
	find: vi.fn(),
	stage: vi.fn(),
	evalsha: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
}))
vi.mock('@/server/redis-client', () => ({
	redis: { scriptLoad: async () => 'script', evalsha: mocks.evalsha },
}))
vi.mock('@/server/logger', () => ({
	log: { debug: vi.fn(), info: vi.fn(), warn: mocks.warn, error: mocks.error },
}))
vi.mock('@/lib/learner-agent/retirement.server', () => ({
	readLearnerAgentStage: mocks.stage,
}))
vi.mock('@/db', () => ({
	db: {
		insert: () => ({ values: mocks.values }),
		query: { deviceVerifications: { findFirst: mocks.find } },
	},
}))
vi.mock('@/db/schema', () => ({
	deviceVerifications: { deviceCode: Symbol('deviceCode') },
}))
import { deviceGrantFromCode } from '@/server/device-token-grant'
import { POST } from './route'
const start = (fields?: Record<string, string>, headers?: HeadersInit) =>
	POST(
		new Request('https://aihero.test/oauth/device/code', {
			method: 'POST',
			headers,
			body: fields ? new URLSearchParams(fields) : undefined,
		}),
	)
beforeEach(() => {
	vi.clearAllMocks()
	mocks.stage.mockResolvedValue('active')
	mocks.evalsha.mockResolvedValue(1)
	mocks.find.mockImplementation(
		async () => mocks.values.mock.calls.at(-1)?.[0],
	)
})
describe('device authorization', () => {
	it.each([undefined, { client_id: 'unknown' }, { client_id: 'aihero-cli' }])(
		'defaults %j to learner-only with a stored client binding',
		async (fields) => {
			const response = await start(fields)
			expect(response.status).toBe(200)
			const body = await response.json()
			expect(deviceGrantFromCode(body.device_code)).toMatchObject({
				scope: 'learner:read',
				clientName:
					fields?.client_id === 'aihero-cli' ? 'aihero-cli' : 'learner-device',
			})
		},
	)
	it('binds an explicit privileged request for the known CLI for approval', async () => {
		const response = await start({
			client_id: 'aihero-cli',
			scope: 'admin:all',
		})
		expect(deviceGrantFromCode((await response.json()).device_code)).toEqual({
			clientName: 'aihero-cli',
			scope: 'admin:all',
		})
	})
	it.each<Record<string, string>>([{}, { client_id: 'unknown' }])(
		'refuses privileged requests without the known client: %j',
		async (fields) => {
			expect((await start({ ...fields, scope: 'admin:all' })).status).toBe(400)
			expect(mocks.values).not.toHaveBeenCalled()
		},
	)
	it.each(['notice', 'retired'])(
		'%s: refuses a new learner sign-in with a clear reason',
		async (stage) => {
			mocks.stage.mockResolvedValue(stage)
			const response = await start({ scope: 'learner:read' })
			expect(response.status).toBe(403)
			const body = await response.json()
			expect(body.error).toBe('access_denied')
			expect(body.error_description).toContain('new connections are closed')
			expect(mocks.values).not.toHaveBeenCalled()
		},
	)
	it('retired: the admin CLI device flow still works', async () => {
		mocks.stage.mockResolvedValue('retired')
		const response = await start({
			client_id: 'aihero-cli',
			scope: 'admin:all',
		})
		expect(response.status).toBe(200)
	})
})

const CODE = /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/

describe('user codes', () => {
	it.each<Record<string, string>>([
		{ scope: 'learner:read' },
		{ client_id: 'aihero-cli', scope: 'admin:all' },
	])('stores and returns the same code for %j', async (fields) => {
		const body = await (await start(fields)).json()
		expect(body.user_code).toMatch(CODE)
		expect(mocks.values).toHaveBeenCalledWith(
			expect.objectContaining({ userCode: body.user_code }),
		)
		expect(body.verification_uri_complete).toMatch(
			new RegExp(`/activate\\?user_code=${body.user_code}$`),
		)
	})
	it('does not repeat, and uses the whole alphabet', async () => {
		for (let i = 0; i < 500; i++) await start()
		const codes = mocks.values.mock.calls.map(([row]) => row.userCode as string)
		expect(new Set(codes).size).toBe(500)
		expect(codes.every((code) => CODE.test(code))).toBe(true)
		expect(new Set(codes.join('').replaceAll('-', '')).size).toBe(32)
	})
})

describe('sign-in start limit', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2030-01-01T00:00:15Z'))
		// Keep Upstash's real keys, window and timeout. Stand in for its Redis
		// script with the clock fixed inside one window.
		const counts = new Map<string, number>()
		mocks.evalsha.mockImplementation(async (_script, [key], [budget]) => {
			const count = (counts.get(key) ?? 0) + 1
			counts.set(key, count)
			return budget - count
		})
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it('allows ten a minute per network, then asks the client to slow down', async () => {
		const headers = {
			'x-real-ip': '192.0.2.1',
			'x-forwarded-for': '192.0.2.2',
		}
		for (let i = 0; i < 10; i++)
			expect((await start(undefined, headers)).status).toBe(200)
		expect(mocks.evalsha).toHaveBeenCalledWith('script', expect.any(Array), [
			10,
			Date.now(),
			60_000,
			1,
		])
		mocks.values.mockClear()

		const limited = await start(undefined, headers)
		expect(limited.status).toBe(429)
		expect(limited.headers.get('retry-after')).toBe('45')
		expect(await limited.json()).toEqual({
			error: 'slow_down',
			error_description: expect.any(String),
		})
		expect(mocks.values).not.toHaveBeenCalled()
		expect(mocks.warn).toHaveBeenCalledWith('oauth.device_code_limited', {
			limit: 'network',
		})

		const other = await start(undefined, { 'x-real-ip': '192.0.2.2' })
		expect(other.status).toBe(200)
	})
	it('does not count a refused request', async () => {
		expect((await start({ scope: 'admin:all' })).status).toBe(400)
		mocks.stage.mockResolvedValue('retired')
		expect((await start({ scope: 'learner:read' })).status).toBe(403)
		expect(mocks.evalsha).not.toHaveBeenCalled()
	})
	it('lets the request through and logs when Redis throws', async () => {
		mocks.evalsha.mockRejectedValue(new Error('offline'))
		const response = await start(undefined, { 'x-real-ip': '192.0.2.3' })
		expect(response.status).toBe(200)
		expect(mocks.error).toHaveBeenCalledWith('oauth.device_code_limit_failed', {
			reason: 'redis',
		})
	})
	it('lets the request through after one second when Redis hangs', async () => {
		mocks.evalsha.mockImplementation(() => new Promise(() => {}))
		const pending = start(undefined, { 'x-real-ip': '192.0.2.4' })
		await vi.waitFor(() => expect(mocks.evalsha).toHaveBeenCalledOnce())
		await vi.advanceTimersByTimeAsync(1000)
		expect((await pending).status).toBe(200)
		expect(mocks.error).toHaveBeenCalledWith('oauth.device_code_limit_failed', {
			reason: 'timeout',
		})
	})
})
