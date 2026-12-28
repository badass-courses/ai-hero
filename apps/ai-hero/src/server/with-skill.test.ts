import { beforeEach, describe, expect, it, vi } from 'vitest'

import { withSkill } from './with-skill'

const loggerMocks = vi.hoisted(() => {
	return {
		createRequestContext: vi.fn(),
		withLogContext: vi.fn(),
		serializeError: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}
})

vi.mock('@/server/logger', () => ({
	createRequestContext: loggerMocks.createRequestContext,
	withLogContext: loggerMocks.withLogContext,
	serializeError: loggerMocks.serializeError,
	log: {
		info: loggerMocks.info,
		warn: loggerMocks.warn,
		error: loggerMocks.error,
	},
}))

describe('withSkill', () => {
	beforeEach(() => {
		vi.clearAllMocks()

		loggerMocks.createRequestContext.mockReturnValue({
			requestId: 'req_test_123',
		})
		loggerMocks.withLogContext.mockImplementation(
			(_context: unknown, fn: () => unknown) => fn(),
		)
		loggerMocks.serializeError.mockImplementation((error: unknown) => ({
			message: error instanceof Error ? error.message : String(error),
		}))
		loggerMocks.info.mockResolvedValue(undefined)
		loggerMocks.warn.mockResolvedValue(undefined)
		loggerMocks.error.mockResolvedValue(undefined)
	})

	it('redacts a comp bearer under an unrelated key, in a key, and in a referer', async () => {
		const selector = 'c5comp_' + 'a'.repeat(40)
		const query = new URLSearchParams([
			['utm_content', selector],
			['q', 'ordinary'],
			[selector, 'value'],
		])
		await withSkill(async () => new Response('ok'))(
			new Request(`https://aihero.dev/api/posts?${query}`, {
				headers: { referer: `https://aihero.dev/cohorts/c5?${query}` },
			}),
		)
		const payload = loggerMocks.info.mock.calls[0]?.[1]
		expect(JSON.stringify(payload)).not.toContain(selector)
		expect(payload).toMatchObject({
			queryKeys: ['[c5-comp-selector]', 'q', 'utm_content'],
			queryParamCount: 3,
		})
		expect(payload.queryString).toContain('q=ordinary')
		expect(payload.queryString).toContain('utm_content=%5Bc5-comp-selector%5D')
		expect(payload.referer).toContain('utm_content=%5Bc5-comp-selector%5D')
	})

	it('redacts an email address, in the referer too, and keeps ids', async () => {
		const query = 'email=sam%40example.test&userEmail=sam&emailId=email-1'
		await withSkill(async () => new Response('ok'))(
			new Request(`https://aihero.dev/api/confirm?${query}`, {
				headers: { referer: `https://aihero.dev/confirm?${query}` },
			}),
		)
		const safe =
			'?email=%5BREDACTED%5D&userEmail=%5BREDACTED%5D&emailId=email-1'
		expect(loggerMocks.info.mock.calls[0]?.[1]).toMatchObject({
			url: `https://aihero.dev/api/confirm${safe}`,
			pathWithQuery: `/api/confirm${safe}`,
			queryString: safe,
			queryKeys: ['email', 'emailId', 'userEmail'],
			referer: `https://aihero.dev/confirm${safe}`,
		})
	})

	it('emits started/completed events and redacts sensitive query params', async () => {
		const handler = withSkill(async () => {
			return new Response(JSON.stringify({ ok: true }), { status: 201 })
		})

		const request = new Request(
			'https://aihero.dev/api/posts?token=super-secret&q=telemetry&apiKey=abc123',
			{
				method: 'POST',
				headers: {
					'user-agent': 'vitest',
					'x-forwarded-for': '203.0.113.5',
				},
			},
		)

		const response = await handler(request)

		expect(response.status).toBe(201)
		expect(loggerMocks.createRequestContext).toHaveBeenCalledWith(request)
		expect(loggerMocks.withLogContext).toHaveBeenCalledWith(
			{ requestId: 'req_test_123' },
			expect.any(Function),
		)

		expect(loggerMocks.info).toHaveBeenNthCalledWith(
			1,
			'api.request.started',
			expect.objectContaining({
				requestId: 'req_test_123',
				path: '/api/posts',
				method: 'POST',
				clientIp: '203.0.113.5',
				queryKeys: ['apiKey', 'q', 'token'],
				queryParamCount: 3,
			}),
		)

		expect(loggerMocks.info).toHaveBeenNthCalledWith(
			2,
			'api.request.completed',
			expect.objectContaining({
				requestId: 'req_test_123',
				path: '/api/posts',
				method: 'POST',
				status: 201,
				ok: true,
				durationMs: expect.any(Number),
				queryKeys: ['apiKey', 'q', 'token'],
				queryParamCount: 3,
			}),
		)

		const startedPayload = loggerMocks.info.mock.calls[0]?.[1] as {
			queryString: string
		}
		expect(startedPayload.queryString).toContain('token=%5BREDACTED%5D')
		expect(startedPayload.queryString).toContain('apiKey=%5BREDACTED%5D')
		expect(startedPayload.queryString).not.toContain('super-secret')
		expect(startedPayload.queryString).not.toContain('abc123')
		expect(loggerMocks.warn).not.toHaveBeenCalled()
		expect(loggerMocks.error).not.toHaveBeenCalled()
	})

	it('redacts url and referer in all four request events', async () => {
		const secrets =
			/url-secret|url-code|ref-secret|ref-code|userinfo-pass|frag-secret/
		const headers = {
			referer:
				'https://user:userinfo-pass@aihero.dev/login?token=ref-secret&code=ref-code&q=keep#frag-secret',
		}
		const target =
			'https://aihero.dev/api/auth/callback?token=url-secret&code=url-code&q=keep#frag-secret'

		await withSkill(async () => new Response('ok'))(
			new Request(target, { headers }),
		)
		await withSkill(async () => new Response('no', { status: 401 }))(
			new Request(target, { headers }),
		)
		await expect(
			withSkill(async () => {
				throw new Error('boom')
			})(new Request(target, { headers })),
		).rejects.toThrow('boom')

		const calls = [
			...loggerMocks.info.mock.calls,
			...loggerMocks.warn.mock.calls,
			...loggerMocks.error.mock.calls,
		]
		expect(calls.map(([event]) => event).sort()).toEqual([
			'api.request.completed',
			'api.request.completed',
			'api.request.failed',
			'api.request.failed_response',
			'api.request.started',
			'api.request.started',
			'api.request.started',
		])
		for (const [, payload] of calls) {
			const { url, referer } = payload as { url: string; referer: string }
			expect(url).toBe(
				'https://aihero.dev/api/auth/callback?token=%5BREDACTED%5D&code=%5BREDACTED%5D&q=keep',
			)
			expect(referer).toBe(
				'https://aihero.dev/login?token=%5BREDACTED%5D&code=%5BREDACTED%5D&q=keep',
			)
			expect(JSON.stringify(payload)).not.toMatch(secrets)
		}
	})

	/** What the log says about a request with this address in its query. */
	async function logged(name: string, address: string) {
		const query = new URLSearchParams([[name, address]])
		await withSkill(async () => new Response('ok'))(
			new Request(`https://aihero.dev/api/x?${query}`, {
				headers: { referer: `https://aihero.dev/login?${query}` },
			}),
		)
		const payload = loggerMocks.info.mock.calls.at(-1)?.[1] as {
			url: string
			referer: string
		}
		expect(new URL(payload.referer).search).toBe(new URL(payload.url).search)
		return {
			text: JSON.stringify(payload),
			value: new URL(payload.url).searchParams.get(name),
		}
	}
	const inside = (address: string, name: string, value: string) =>
		`${address}?${new URLSearchParams([[name, value]])}`
	const hidden = '%5BREDACTED%5D'
	const page = 'https://aihero.dev/courses/one'

	it.each([
		[
			'an address',
			`${page}?code=typed&q=keep`,
			`${page}?code=${hidden}&q=keep`,
		],
		['a path', '/courses/one?code=typed', `/courses/one?code=${hidden}`],
		['no slash', 'courses/one?code=typed', `courses/one?code=${hidden}`],
		['a space', '/courses/my one?code=typed', `/courses/my one?code=${hidden}`],
		[
			'an address and a hash',
			`${page}?code=typed#typed`,
			`${page}?code=${hidden}`,
		],
		[
			'a code with an &',
			`${page}?code=typed%26typed`,
			`${page}?code=${hidden}`,
		],
		[
			'coupon ids',
			`${page}?coupon=typed&claim=typed&couponId=typed&usedCouponId=typed`,
			`${page}?coupon=${hidden}&claim=${hidden}&couponId=${hidden}&usedCouponId=${hidden}`,
		],
		['an email', `${page}?email=typed`, `${page}?email=${hidden}`],
	])('redacts inside a value that is %s', async (_, address, safe) => {
		const { text, value } = await logged('cancelUrl', address)
		expect(value).toBe(safe)
		expect(text).not.toContain('typed')
	})

	it.each([1, 2, 3])(
		'redacts an address encoded %i times more',
		async (more) => {
			let address = `${page}?code=typed&q=keep`
			for (let i = 0; i < more; i++) address = encodeURIComponent(address)
			const { text, value } = await logged('cancelUrl', address)
			expect(value).toBe(`${page}?code=${hidden}&q=keep`)
			expect(text).not.toContain('typed')
		},
	)

	it('redacts an address inside an address', async () => {
		const back = inside(
			'/subscribe/logged-in',
			'cancelUrl',
			`${page}?code=typed%26typed`,
		)
		const login = inside('/login', 'callbackUrl', back)
		for (const address of [back, login, encodeURIComponent(login)]) {
			const { text, value } = await logged('callbackUrl', address)
			expect(text).not.toContain('typed')
			expect(value).toContain('REDACTED')
			expect(value).toContain('courses')
		}
	})

	it.each([
		`${page}?utm_source=mail&q=a+b%20c#top`,
		page,
		'/courses/one?x=%E0%A4%A&empty',
		'%E0%A4%A%3Fq%3D1',
		'http://[?q=1',
		'what is a session? auth tokens and code=1',
		'100% sure?',
		'?',
		'',
	])('leaves %j as it is', async (value) => {
		expect((await logged('q', value)).value).toBe(value)
	})

	it('keeps a coupon id in the query itself', async () => {
		expect((await logged('usedCouponId', 'coupon_1')).value).toBe('coupon_1')
	})

	it('gives up on an endless address without throwing', async () => {
		let address = `${page}?code=typed`
		for (let i = 0; i < 12; i++) address = inside('/login', 'next', address)
		expect((await logged('next', address)).text).not.toContain('typed')
		const nested = `${'?a='.repeat(5000)}?code=typed`
		expect((await logged('next', nested)).text).not.toContain('typed')
		const encoded = `%${'25'.repeat(5000)}3Fcode=typed`
		expect((await logged('next', encoded)).value).toBe('[REDACTED]')
	})

	it('emits null for an invalid or relative referer', async () => {
		const handler = withSkill(async () => new Response('ok'))
		for (const referer of ['not a url', '/login?token=ref-secret']) {
			loggerMocks.info.mockClear()
			await handler(
				new Request('https://aihero.dev/api/x', { headers: { referer } }),
			)
			for (const [, payload] of loggerMocks.info.mock.calls) {
				expect((payload as { referer: unknown }).referer).toBeNull()
				expect(JSON.stringify(payload)).not.toContain('ref-secret')
			}
		}
	})

	it('passes through additional handler args and preserves the response', async () => {
		const handler = withSkill(
			async (_request: Request, context: { params: { lessonId: string } }) => {
				return new Response(context.params.lessonId, { status: 202 })
			},
		)

		const request = new Request('https://aihero.dev/api/lessons/lesson-123')
		const response = await handler(request, {
			params: { lessonId: 'lesson-123' },
		})

		expect(response.status).toBe(202)
		expect(await response.text()).toBe('lesson-123')
		expect(loggerMocks.info).toHaveBeenCalledTimes(2)
		expect(loggerMocks.warn).not.toHaveBeenCalled()
		expect(loggerMocks.error).not.toHaveBeenCalled()
	})

	it('emits failed telemetry with serialized error and rethrows', async () => {
		const failure = new Error('handler exploded')
		const serialized = { message: 'handler exploded', name: 'Error' }
		loggerMocks.serializeError.mockReturnValue(serialized)

		const handler = withSkill(async () => {
			throw failure
		})

		const request = new Request(
			'https://aihero.dev/api/fail?password=secret-pass',
		)

		await expect(handler(request)).rejects.toThrow('handler exploded')

		expect(loggerMocks.info).toHaveBeenCalledTimes(1)
		expect(loggerMocks.warn).not.toHaveBeenCalled()
		expect(loggerMocks.error).toHaveBeenCalledWith(
			'api.request.failed',
			expect.objectContaining({
				requestId: 'req_test_123',
				path: '/api/fail',
				method: 'GET',
				durationMs: expect.any(Number),
				error: serialized,
				queryKeys: ['password'],
				queryParamCount: 1,
				queryString: '?password=%5BREDACTED%5D',
			}),
		)
	})

	it('emits failed_response telemetry with deployment metadata for 4xx responses', async () => {
		const handler = withSkill(async () => {
			return new Response(JSON.stringify({ error: 'Unauthorized' }), {
				status: 401,
			})
		})

		const request = new Request(
			'https://aihero-dev.vercel.app/api/shortlinks?analytics=true&id=123',
			{
				headers: {
					'x-vercel-env': 'production',
					'x-vercel-id': 'iad1::abcd-1234',
					'x-forwarded-host': 'www.aihero.dev',
				},
			},
		)

		const response = await handler(request)
		expect(response.status).toBe(401)

		expect(loggerMocks.warn).toHaveBeenCalledWith(
			'api.request.failed_response',
			expect.objectContaining({
				requestId: 'req_test_123',
				statusCode: 401,
				path: '/api/shortlinks',
				pathWithQuery: '/api/shortlinks?analytics=true&id=123',
				host: 'aihero-dev.vercel.app',
				forwardedHost: 'www.aihero.dev',
				vercelEnv: 'production',
				vercelId: 'iad1::abcd-1234',
			}),
		)
	})
	describe('route-scoped started', () => {
		const events = () => loggerMocks.info.mock.calls.map(([event]) => event)

		it.each([
			'/api/auth/session',
			'/api/auth/session/',
			'/api/trpc',
			'/api/trpc/',
			'/api/trpc/x.y',
			'/api/trpc/a.b,c.d',
		])('skips started but emits completed for %s', async (path) => {
			await withSkill(async () => new Response('ok'))(
				new Request(`https://aihero.dev${path}?token=s3cret&batch=1`),
			)
			expect(events()).toEqual(['api.request.completed'])
			const payload = loggerMocks.info.mock.calls[0]?.[1]
			expect(JSON.stringify(payload)).not.toContain('s3cret')
		})

		it.each([
			'/api/auth/sessionfoo',
			'/api/auth/session-x',
			'/api/auth/session/x',
			'/api/trpcx',
			'/api/trpc-other',
			'/api/auth/callback/github',
			'/api/auth/confirm',
			'/api/inngest',
			'/api/checkout',
			'/api/stripe/webhook',
		])('keeps started for %s', async (path) => {
			await withSkill(async () => new Response('ok'))(
				new Request(`https://aihero.dev${path}`),
			)
			expect(events()).toEqual(['api.request.started', 'api.request.completed'])
		})

		it('does not match on the query string', async () => {
			await withSkill(async () => new Response('ok'))(
				new Request('https://aihero.dev/api/other?next=/api/trpc/x'),
			)
			expect(events()).toEqual(['api.request.started', 'api.request.completed'])
		})

		it('still emits completed and failed_response for a 500', async () => {
			await withSkill(async () => new Response('no', { status: 500 }))(
				new Request('https://aihero.dev/api/trpc/x.y'),
			)
			expect(events()).toEqual(['api.request.completed'])
			expect(loggerMocks.error).toHaveBeenCalledWith(
				'api.request.failed_response',
				expect.objectContaining({ statusCode: 500, path: '/api/trpc/x.y' }),
			)
		})

		it('still emits failed for a throw', async () => {
			await expect(
				withSkill(async () => {
					throw new Error('boom')
				})(new Request('https://aihero.dev/api/auth/session')),
			).rejects.toThrow('boom')
			expect(events()).toEqual([])
			expect(loggerMocks.error).toHaveBeenCalledWith(
				'api.request.failed',
				expect.objectContaining({ path: '/api/auth/session' }),
			)
		})
	})

	describe('agent capability discovery headers', () => {
		it('adds Link and X-AIHero-Capabilities on 2xx Bearer API responses', async () => {
			const response = await withSkill(
				async () =>
					new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { Link: '</existing>; rel="prev"' },
					}),
			)(
				new Request('https://www.aihero.dev/api/posts', {
					headers: { Authorization: 'Bearer aih_pat_test_secret' },
				}),
			)
			expect(response.headers.get('link')).toContain('</existing>; rel="prev"')
			expect(response.headers.get('link')).toContain('/api/mcp')
			expect(response.headers.get('link')).toContain('/api/capabilities')
			expect(response.headers.get('x-aihero-capabilities')).toContain(
				'POST /api/mcp',
			)
			expect(response.headers.get('x-aihero-capabilities')).toContain(
				'GET /api/capabilities',
			)
		})

		it('omits discovery headers on unauthenticated, error, and MCP/capabilities responses', async () => {
			const unauthed = await withSkill(async () => new Response('ok'))(
				new Request('https://www.aihero.dev/api/posts'),
			)
			expect(unauthed.headers.get('x-aihero-capabilities')).toBeNull()

			const rejected = await withSkill(
				async () => new Response('nope', { status: 401 }),
			)(
				new Request('https://www.aihero.dev/api/posts', {
					headers: { Authorization: 'Bearer bad' },
				}),
			)
			expect(rejected.headers.get('x-aihero-capabilities')).toBeNull()

			for (const path of [
				'/api/mcp',
				'/api/capabilities',
				'/api/capabilities/cms__posts',
			]) {
				const alreadyCapability = await withSkill(
					async () => new Response('ok'),
				)(
					new Request(`https://www.aihero.dev${path}`, {
						headers: { Authorization: 'Bearer aih_pat_test_secret' },
					}),
				)
				expect(
					alreadyCapability.headers.get('x-aihero-capabilities'),
				).toBeNull()
			}
		})
	})
})
