import { beforeEach, describe, expect, it, vi } from 'vitest'

import { isSignedInForSure } from './confirmed-session'

const mocks = vi.hoisted(() => ({
	cookie: undefined as string | undefined,
	row: vi.fn(),
	auth: vi.fn(),
}))
vi.mock('next/headers', () => ({
	cookies: async () => ({
		get: (name: string) =>
			mocks.cookie && name === '__Secure-authjs.session-token'
				? { value: mocks.cookie }
				: undefined,
	}),
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: { getSessionAndUser: mocks.row },
}))
vi.mock('./auth', () => ({ getServerAuthSession: mocks.auth }))

const session = (expires = Date.now() + 60_000) => ({
	session: { userId: 'user-1', expires: new Date(expires) },
	user: { id: 'user-1' },
})

describe('being sure about a session', () => {
	beforeEach(() => {
		vi.resetAllMocks()
		mocks.cookie = 'token'
		mocks.row.mockResolvedValue(session())
		mocks.auth.mockResolvedValue({ session: { user: { id: 'user-1' } } })
	})

	it('knows a signed-in viewer', async () => {
		await expect(isSignedInForSure()).resolves.toBe(true)
	})

	it.each([
		['there is no cookie', () => (mocks.cookie = undefined)],
		['the session is gone', () => mocks.row.mockResolvedValue(null)],
		['the session has run out', () => mocks.row.mockResolvedValue(session(1))],
	])('knows a signed-out viewer when %s', async (_, arrange) => {
		arrange()
		await expect(isSignedInForSure()).resolves.toBe(false)
	})

	it.each([
		[
			'the session cannot be read',
			() => mocks.row.mockRejectedValue(new Error('offline')),
		],
		[
			'the login library calls a live session signed out',
			() => mocks.auth.mockResolvedValue({ session: null }),
		],
	])('throws when %s', async (_, arrange) => {
		arrange()
		await expect(isSignedInForSure()).rejects.toThrow()
	})
})
