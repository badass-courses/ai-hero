import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from './route'

const mocks = vi.hoisted(() => ({
	limit: vi.fn(),
	info: vi.fn(async () => {}),
}))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://www.example.test' },
}))
vi.mock('@/server/logger', () => ({ log: { info: mocks.info } }))
vi.mock('@/server/redis-client', () => ({ redis: {} }))
vi.mock('@upstash/ratelimit', () => ({
	Ratelimit: class {
		static slidingWindow() {}
		limit = mocks.limit
	},
}))

const post = (body: unknown, origin = 'https://www.example.test') =>
	POST(
		new NextRequest('https://www.example.test/api/telemetry/signed-playback', {
			method: 'POST',
			headers: { origin, 'content-type': 'application/json' },
			body: typeof body === 'string' ? body : JSON.stringify(body),
		}),
	)
const ASSET = 'Zx8jd7M77xQgf2NzuocJRPYdSdEfY5dLlcRwFARtgQqU'
const fallback = {
	event: 'fallback',
	assetId: ASSET,
	reason: 'renewal_failed',
}
const playerError = {
	event: 'player_error',
	assetId: ASSET,
	code: 2,
	muxCode: 2403210,
	status: 403,
}

describe('signed playback events from the browser', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.stubEnv('VERCEL_ENV', 'production')
		mocks.limit.mockResolvedValue({ success: true })
	})

	it.each([fallback, playerError])('logs $event by video', async (event) => {
		expect((await post(event)).status).toBe(204)
		const { event: name, ...data } = event
		expect(mocks.info).toHaveBeenCalledWith(`video.signed_playback.${name}`, {
			...data,
			source: 'player',
		})
	})

	it.each([
		['an unknown reason', { ...fallback, reason: 'free text' }],
		['an extra field', { ...playerError, email: 'viewer@example.test' }],
		['words', { ...fallback, assetId: 'ignore.previous.instructions' }],
		[
			'words of the right length',
			{ ...playerError, assetId: `${'a-'.repeat(20)}a` },
		],
		['an id that is too short', { ...fallback, assetId: 'abc123' }],
		['an id that is too long', { ...fallback, assetId: 'a'.repeat(65) }],
		['a broken body', '{'],
	])('logs nothing for %s', async (_, body) => {
		expect((await post(body)).status).toBe(400)
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('takes events only from our own pages', async () => {
		expect((await post(fallback, 'https://elsewhere.test')).status).toBe(403)
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('drops a flood, but keeps counting when the limiter is down', async () => {
		mocks.limit.mockResolvedValue({ success: false })
		expect((await post(fallback)).status).toBe(429)
		mocks.limit.mockRejectedValue(new Error('offline'))
		expect((await post(fallback)).status).toBe(204)
	})
})
