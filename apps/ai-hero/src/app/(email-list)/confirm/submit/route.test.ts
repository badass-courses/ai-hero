import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { bind, after } = vi.hoisted(() => ({
	bind: vi.fn(),
	after: vi.fn<[task: () => Promise<void>], void>(),
}))
vi.mock('next/server', async (importOriginal) => ({
	...(await importOriginal<typeof import('next/server')>()),
	after,
}))
vi.mock('@/lib/signup-survey/ownership.server', () => ({
	bindAcceptedConfirmation: bind,
}))

const logs = vi.hoisted(() => ({
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
}))
vi.mock('@/env.mjs', () => ({
	env: { DROVR_API_BASE_URL: 'https://drovr.test' },
}))
vi.mock('@/server/logger', () => ({ log: logs }))
vi.mock('@/server/with-skill', () => ({
	withSkill: <Handler>(handler: Handler) => handler,
}))

import { POST } from './route'

const token = 'c1.eyJjIjoiYyJ9.c2lnbmF0dXJl'
let fetcher: ReturnType<
	typeof vi.fn<[string | URL | Request, RequestInit?], Promise<Response>>
>

const submit = (
	fields: Record<string, string>,
	headers: Record<string, string> = { origin: 'https://www.aihero.dev' },
	requestOrigin = 'https://www.aihero.dev',
) =>
	POST(
		new NextRequest(`${requestOrigin}/confirm/submit`, {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				...headers,
			},
			body: new URLSearchParams(fields).toString(),
		}),
	)

beforeEach(() => {
	vi.clearAllMocks()
	fetcher = vi.fn<[string | URL | Request, RequestInit?], Promise<Response>>(
		async () => Response.json({ status: 'confirmed' }),
	)
	vi.stubGlobal('fetch', fetcher)
})
afterEach(() => {
	vi.unstubAllGlobals()
})

describe('POST /confirm/submit: the only place a double opt-in is confirmed', () => {
	it('confirms through drovr and 303s to /confirm with the result', async () => {
		const response = await submit({ t: token, action: 'confirm' })

		expect(response.status).toBe(303)
		expect(response.headers.get('location')).toBe(
			`https://www.aihero.dev/confirm?t=${encodeURIComponent(token)}&result=confirmed`,
		)
		expect(fetcher).toHaveBeenCalledTimes(1)
		expect(String(fetcher.mock.calls[0]?.[0])).toBe(
			'https://drovr.test/confirm',
		)
		expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
			method: 'POST',
			body: JSON.stringify({ token }),
		})
	})

	it('binds the matching browser cookie only after a confirmed or already-confirmed POST', async () => {
		const headers = {
			origin: 'https://www.aihero.dev',
			cookie: 'aih_signup_survey=proof',
		}
		for (const status of ['confirmed', 'already-confirmed']) {
			fetcher.mockResolvedValueOnce(Response.json({ status }))
			expect((await submit({ t: token }, headers)).status).toBe(303)
			await after.mock.lastCall?.[0]()
		}
		expect(bind.mock.calls).toEqual(
			Array(2).fill([token, [{ name: 'aih_signup_survey', value: 'proof' }]]),
		)
		fetcher.mockResolvedValueOnce(new Response(null, { status: 410 }))
		await submit({ t: token }, headers)
		await submit({ t: token })
		expect(bind).toHaveBeenCalledTimes(2)
		expect(after).toHaveBeenCalledTimes(2)
	})

	it('returns the confirm redirect without waiting for a slow proof attachment', async () => {
		const pending = Promise.withResolvers<void>()
		bind.mockReturnValueOnce(pending.promise)
		const response = await submit(
			{ t: token },
			{
				origin: 'https://www.aihero.dev',
				cookie: 'aih_signup_survey=proof',
			},
		)
		expect(response.status).toBe(303)
		expect(bind).not.toHaveBeenCalled()
		expect(after).toHaveBeenCalledOnce()
		const task = after.mock.lastCall?.[0]()
		await vi.waitFor(() => expect(bind).toHaveBeenCalledOnce())
		pending.resolve()
		await task
	})

	it('asks for a new link on action=resend', async () => {
		fetcher.mockImplementation(async () =>
			Response.json({ status: 'requested' }, { status: 202 }),
		)
		const response = await submit({ t: token, action: 'resend' })

		expect(String(fetcher.mock.calls[0]?.[0])).toBe(
			'https://drovr.test/confirm/resend',
		)
		expect(response.headers.get('location')).toContain('result=resent')
	})

	it('carries an expired or suppressed answer back to the page', async () => {
		fetcher.mockImplementation(async () => new Response(null, { status: 410 }))
		expect((await submit({ t: token })).headers.get('location')).toContain(
			'result=expired',
		)
		fetcher.mockImplementation(async () => new Response(null, { status: 409 }))
		expect((await submit({ t: token })).headers.get('location')).toContain(
			'result=suppressed',
		)
	})

	it.each(['preview', 'production', undefined])('restricts confirmation origins on %s', async (deployment) => {
		vi.stubEnv('VERCEL_ENV', deployment ?? '')
		if (deployment === undefined) delete process.env.VERCEL_ENV
		vi.stubEnv('VERCEL_URL', 'deployment.example.test')
		const canonicalOrigin = 'https://www.aihero.dev'
		const previewOrigin = 'https://deployment.example.test'
		const preview = deployment === 'preview'
		try {
			for (const origin of [canonicalOrigin, 'https://aihero.dev', previewOrigin]) {
				const response = await submit({ t: token }, { origin }, preview ? previewOrigin : canonicalOrigin)
				expect(response.status).toBe((preview ? origin === previewOrigin : origin !== previewOrigin) ? 303 : 403)
			}
			expect(fetcher).toHaveBeenCalledTimes(preview ? 1 : 2)
		} finally {
			vi.unstubAllEnvs()
		}
	})

	it.each([
		['a cross-site Origin', { origin: 'https://evil.example' }],
		['an opaque Origin', { origin: 'null' }],
		['no Origin and no fetch metadata', {}],
		['no Origin and a cross-site fetch', { 'sec-fetch-site': 'cross-site' }],
	])('refuses %s with 403 and never reaches drovr', async (_, headers) => {
		const response = await submit({ t: token, action: 'confirm' }, headers)

		expect(response.status).toBe(403)
		expect(fetcher).not.toHaveBeenCalled()
		expect(JSON.stringify(logs.warn.mock.calls)).not.toContain(token)
	})

	it('accepts the apex origin and a same-origin fetch without Origin', async () => {
		expect(
			(await submit({ t: token }, { origin: 'https://aihero.dev' })).status,
		).toBe(303)
		expect(
			(await submit({ t: token }, { 'sec-fetch-site': 'same-origin' })).status,
		).toBe(303)
	})

	it('never logs the token', async () => {
		await submit({ t: token, action: 'confirm' })
		expect(JSON.stringify(logs.info.mock.calls)).not.toContain(token)
	})
})
