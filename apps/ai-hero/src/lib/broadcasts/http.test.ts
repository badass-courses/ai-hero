import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
import {
	createPersonalAccessToken,
	type PersonalAccessTokenScope,
} from '../personal-access-tokens'
import { buildPersonalAccessTokenAbility } from '@/server/pat-scopes'
import { handler, type Operation } from './http'
import { log } from '@/server/logger'
import { encodeHistory, HistoryFull } from './mysql'
import { broadcastEdit } from './schema'

const mocks = vi.hoisted(() => ({
	find: vi.fn(),
	device: vi.fn(),
	session: vi.fn(),
	limit: vi.fn(),
	window: [] as [number, string][],
	mutate: vi.fn(),
	get: vi.fn(),
	hashSecret: 'unit-test-only',
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			personalAccessToken: { findFirst: mocks.find },
			deviceAccessToken: { findFirst: mocks.device },
		},
		update: () => ({ set: () => ({ where: vi.fn() }) }),
	},
}))
vi.mock('@/env.mjs', () => ({
	env: { PERSONAL_ACCESS_TOKEN_SECRET: mocks.hashSecret },
}))
vi.mock('@/lib/learner-agent/oauth/client-name', () => ({
	clientNamesFor: async () => new Map([['unit-device', 'aihero-cli']]),
}))
vi.mock('@/server/logger', () => ({
	log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/server/redis-client', () => ({ redis: {} }))
vi.mock('@upstash/ratelimit', () => ({
	Ratelimit: class {
		static slidingWindow = (count: number, window: string) => {
			mocks.window.push([count, window])
		}
		limit = mocks.limit
	},
}))
vi.mock('./service', () => ({
	broadcasts: { get: mocks.get, mutate: mocks.mutate },
}))

function token(
	scope: PersonalAccessTokenScope | PersonalAccessTokenScope[],
	revoked = false,
) {
	const user = {
		id: 'owner',
		email: 'owner@example.org',
		name: 'Owner',
		fields: {},
		roles: [],
	}
	const pat = createPersonalAccessToken({
		name: 'test',
		userId: user.id,
		hashSecret: mocks.hashSecret,
		scopes: Array.isArray(scope) ? scope : [scope],
	})
	mocks.find.mockResolvedValue({
		...pat.record,
		user,
		revokedAt: revoked ? new Date() : null,
	})
	return pat.rawToken
}
function call(
	operation: Operation,
	credential?: string,
	body?: unknown,
	revision?: string,
	query = '',
	headers: Record<string, string> = {},
) {
	const request = new NextRequest(
		'https://example.org/api/broadcasts/one' + query,
		{
			method: operation === 'get' ? 'GET' : 'PATCH',
			headers: {
				...(credential ? { Authorization: `Bearer ${credential}` } : {}),
				...(revision ? { 'X-AIH-Expected-Revision': revision } : {}),
				origin: 'https://example.org',
				...headers,
			},
			body: body instanceof ReadableStream ? body : JSON.stringify(body),
			...(body instanceof ReadableStream ? { duplex: 'half' as const } : {}),
		},
	)
	return handler(operation)(request, { params: Promise.resolve({ id: 'one' }) })
}
beforeEach(() => {
	vi.clearAllMocks()
	mocks.session.mockResolvedValue({ session: null })
	mocks.get.mockResolvedValue({ id: 'one' })
	mocks.mutate.mockResolvedValue({ version: 2 })
	mocks.limit.mockResolvedValue({ success: true })
})
it('requires an active token with the exact scope, even with an admin cookie', async () => {
	expect((await call('get')).status).toBe(401)
	mocks.session.mockResolvedValue({
		session: { user: { id: 'owner' } },
		ability: { can: () => true },
	})
	expect((await call('get')).status).toBe(200)
	expect((await call('get', token('email:read', true))).status).toBe(401)
	expect((await call('get', token('email:write'))).status).toBe(403)
	expect((await call('get', token('content:read'))).status).toBe(403)
	expect(
		(await call('edit', token('email:read'), { label: '' }, '1')).status,
	).toBe(403)
	expect((await call('get', token('email:read'))).status).toBe(200)
	expect(
		(await call('edit', token('email:write'), { label: '' }, '1')).status,
	).toBe(200)
	expect(
		buildPersonalAccessTokenAbility(['email:write', 'email:read']).rules,
	).toEqual([])
})
it('returns the current version with a stale save and rejects mixed copy input', async () => {
	const pat = token('email:write')
	const mixed = await call('create', pat, { from: { id: 'one' }, body: '' })
	expect(mixed.status).toBe(400)
	expect(await mixed.json()).toMatchObject({
		code: 'unknown-field',
		error: expect.stringContaining('body'),
	})
	const { BroadcastError } = await import('./drafts')
	mocks.mutate.mockRejectedValueOnce(
		new BroadcastError(409, 'stale-version', 'Read the latest version.', 3),
	)
	const stale = await call('edit', pat, { subject: '' }, '1')
	expect(stale.status).toBe(409)
	expect(await stale.json()).toMatchObject({
		code: 'stale-version',
		currentVersion: 3,
		docs: '/api',
	})
})
it('accepts empty streams on discard and restore and ends approval only on request', async () => {
	const pat = token('email:write')
	for (const op of ['restore', 'discard'] as const) {
		const response = await call(
			op,
			pat,
			new ReadableStream({
				start(c) {
					c.close()
				},
			}),
			'1',
		)
		expect(response.status).toBe(200)
	}
	expect(mocks.mutate.mock.calls[1]?.[1]).toMatchObject({
		op: 'discard',
		endsApproval: false,
	})
	for (const flag of [false, true]) {
		expect(
			(await call('discard', pat, undefined, '1', '?endsApproval=' + flag))
				.status,
		).toBe(200)
		expect(mocks.mutate.mock.lastCall?.[1].endsApproval).toBe(flag)
	}
	expect((await call('restore', pat, { extra: 1 }, '1')).status).toBe(400)
})
it('denies non-admin sessions on all nine operations', async () => {
	mocks.session.mockResolvedValue({
		session: { user: { id: 'user' } },
		ability: { can: () => false },
	})
	for (const op of [
		'list',
		'create',
		'get',
		'edit',
		'discard',
		'restore',
		'versions',
		'version',
		'results',
	] as const)
		expect((await call(op)).status, op).toBe(403)
})
it('rejects foreign session writes and broken authorization even with an admin cookie', async () => {
	mocks.session.mockResolvedValue({
		session: { user: { id: 'user' } },
		ability: { can: () => true },
	})
	expect(
		(
			await call('create', undefined, { subject: 's' }, undefined, '', {
				origin: 'https://other.example.org',
			})
		).status,
	).toBe(403)
	expect(
		(
			await call('get', undefined, undefined, undefined, '', {
				Authorization: 'Basic invalid',
			})
		).status,
	).toBe(401)
})
it('refuses unknown query fields and caps validation details', async () => {
	const pat = token('email:read')
	for (const op of ['get', 'list'] as const)
		expect((await call(op, pat, undefined, undefined, '?extra=1')).status).toBe(
			400,
		)
	const response = await call(
		'create',
		token('email:write'),
		Object.fromEntries(Array.from({ length: 101 }, (_, i) => ['field' + i, i])),
	)
	const answer = await response.json()
	expect(answer.issues.length).toBeLessThanOrEqual(20)
	expect(JSON.stringify(answer)).not.toContain('field100')
})
it('bounds unknown field names in both the message and the issue', async () => {
	const prefix = '🟢'.repeat(100)
	const response = await call('create', token('email:write'), {
		subject: 's',
		[prefix + 'x'.repeat(500000)]: 1,
	})
	expect(response.status).toBe(400)
	const answer = await response.json()
	expect(answer.issues[0].keys).toEqual([prefix])
	expect(answer.error).toBe('Unknown fields: ' + prefix + '.')
	expect(JSON.stringify(answer).length).toBeLessThan(1000)
})
it('returns private 201 responses and requires read as well as write to copy', async () => {
	const copy = { from: { id: 'one' } }
	const pat = token('email:write')
	const denied = await call('create', pat, copy)
	expect(denied.status).toBe(403)
	expect(denied.headers.get('cache-control')).toContain('no-store')
	expect(mocks.mutate).not.toHaveBeenCalled()
	const response = await call('create', pat, { subject: 's' })
	expect(response.status).toBe(201)
	expect(response.headers.get('cache-control')).toContain('no-store')
	expect(
		(await call('create', token(['email:read', 'email:write']), copy)).status,
	).toBe(201)
})
it('limits each token separately to 120 per minute and allows slow Redis', async () => {
	expect(mocks.window).toEqual([[120, '1 m']])
	mocks.limit.mockResolvedValueOnce({ success: false, reason: 'timeout' })
	const pat = token('email:read')
	expect((await call('get', pat)).status).toBe(200)
	expect((await call('get', pat)).status).toBe(200)
	expect((await call('get', token('email:read'))).status).toBe(200)
	const keys = mocks.limit.mock.calls.map(([k]) => k)
	expect(keys[0]).toBe(keys[1])
	expect(keys[0]).not.toBe(keys[2])
})
it.each([
	[1105, 'ER_UNKNOWN_ERROR', 503],
	[1317, 'ER_QUERY_INTERRUPTED', 503],
	[2002, undefined, 503],
	[2003, undefined, 503],
	[2006, undefined, 503],
	[2013, undefined, 503],
	[9999, 'ER_UNKNOWN_ERROR', 500],
] as const)(
	'classifies database errno %i without logging SQL',
	async (errno, code, status) => {
		mocks.get.mockRejectedValueOnce(
			Object.assign(new Error('private statement and values'), { errno, code }),
		)
		expect((await call('get', token('email:read'))).status).toBe(status)
		expect(log.error).toHaveBeenCalledWith('broadcast.request_failed', {
			operation: 'get',
			name: 'Error',
			code: code ?? 'UNKNOWN',
			errno,
		})
		expect(JSON.stringify(vi.mocked(log.error).mock.calls)).not.toContain(
			'private',
		)
	},
)
it('logs only operation and driver code on unexpected failures', async () => {
	mocks.get.mockRejectedValueOnce(
		Object.assign(new Error('private detail'), {
			code: 'ER_PARSE_ERROR',
			sql: 'private query',
		}),
	)
	const response = await call('get', token('email:read'))
	expect(response.status).toBe(500)
	expect((await response.json()).error).not.toMatch(/retry/i)
	mocks.get.mockRejectedValueOnce(
		Object.assign(new Error(), { code: 'ECONNRESET' }),
	)
	expect((await call('get', token('email:read'))).status).toBe(503)
	expect(log.error).toHaveBeenCalledWith('broadcast.request_failed', {
		operation: 'get',
		name: 'Error',
		code: 'ER_PARSE_ERROR',
	})
	expect(JSON.stringify(vi.mocked(log.error).mock.calls)).not.toContain(
		'private',
	)
})
it('limits the serialized UTF-8 history, not the number of versions', () => {
	expect(encodeHistory({ versions: Array(10000).fill({}) })).toContain(
		'versions',
	)
	const part = '🟢'.repeat(50000)
	expect(() =>
		encodeHistory({ versions: Array(252).fill({ body: part }) }),
	).toThrow(HistoryFull)
})
it('rejects an active admin device token', async () => {
	mocks.device.mockResolvedValue({
		token: 'unit-device',
		scope: 'admin:all',
		createdAt: new Date(),
		verifiedBy: {
			id: 'admin',
			email: 'admin@example.org',
			name: 'Admin',
			fields: {},
			roles: [
				{
					active: true,
					deletedAt: null,
					role: {
						id: 'role',
						name: 'admin',
						description: null,
						active: true,
						deletedAt: null,
					},
				},
			],
		},
	})
	expect((await call('get', 'unit-device')).status).toBe(403)
})
it('requires the revision and names every unknown field', async () => {
	const pat = token('email:write')
	expect((await call('edit', pat, { subject: '' })).status).toBe(428)
	const response = await call(
		'edit',
		pat,
		{ label: '', sender: null, extra: true },
		'1',
	)
	expect(response.status).toBe(400)
	expect(await response.json()).toMatchObject({
		code: 'unknown-field',
		docs: '/api',
		error: expect.stringMatching(/sender.*extra/),
	})
	expect(mocks.mutate).not.toHaveBeenCalled()
})
it('throttles per token but not on Redis failures', async () => {
	const pat = token('email:read')
	mocks.limit.mockResolvedValueOnce({
		success: false,
		reset: Date.now() + 5000,
	})
	const response = await call('get', pat)
	expect(response.status).toBe(429)
	expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0)
	mocks.limit.mockRejectedValueOnce(new Error('offline'))
	expect((await call('get', pat)).status).toBe(200)
})
it('counts code points for lines and UTF-8 bytes for Markdown', () => {
	for (const [field, size] of [
		['label', 100],
		['subject', 200],
		['preview', 250],
		['body', 50000],
	] as const) {
		expect(broadcastEdit.safeParse({ [field]: '\ud83d' }).success).toBe(false)
		const exact = '🟢'.repeat(size)
		expect(broadcastEdit.safeParse({ [field]: exact }).success).toBe(true)
		expect(broadcastEdit.safeParse({ [field]: exact + 'x' }).success).toBe(
			false,
		)
	}
	for (const input of [
		{},
		{ endsApproval: true },
		{ subject: '\n' },
		{ preview: '\r' },
		{ subject: '\u2028' },
	])
		expect(broadcastEdit.safeParse(input).success).toBe(false)
})
