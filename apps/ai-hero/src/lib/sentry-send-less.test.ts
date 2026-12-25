import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// Sentry gets errors only, without page address queries: no traces, no session
// replays.
const { init, replayIntegration, requestDataIntegration } = vi.hoisted(() => ({
	init: vi.fn(),
	replayIntegration: vi.fn(),
	requestDataIntegration: vi.fn((options: object) => options),
}))
vi.mock('@sentry/nextjs', () => ({
	init,
	replayIntegration,
	requestDataIntegration,
}))

const configs = {
	server: () => import('../../sentry.server.config'),
	edge: () => import('../../sentry.edge.config'),
	client: () => import('../../sentry.client.config'),
}

describe.each(Object.entries(configs))('the %s config', (name, load) => {
	let config: any
	beforeAll(async () => {
		init.mockClear()
		await load()
		config = init.mock.calls[0]?.[0]
	})

	it('sends no traces and no session replays', () => {
		expect(config.tracesSampleRate).toBe(0)
		// The rate alone loses to a caller that asks for a trace.
		expect(config.tracesSampler({ parentSampled: true })).toBe(0)
		expect(config.replaysSessionSampleRate ?? 0).toBe(0)
		expect(config.replaysOnErrorSampleRate ?? 0).toBe(0)
		expect(replayIntegration).not.toHaveBeenCalled()
	})

	it('keeps the request out of reports that skip the cleaner', () => {
		expect(config.integrations).toEqual(
			name === 'client'
				? undefined
				: [
						{
							include: {
								cookies: false,
								data: false,
								headers: false,
								query_string: false,
								url: false,
							},
						},
					],
		)
	})

	it('sends an error with only the plain parts of its request', () => {
		const event = {
			message: 'boom',
			release: 'r1',
			fingerprint: ['f1'],
			exception: { values: [{ type: 'Error', value: 'boom' }] },
			request: {
				method: 'GET',
				url: 'https://example.test/welcome?token=made-up#made-up',
				query_string: 'token=made-up',
				cookies: { session: 'made-up' },
				data: { password: 'made-up' },
				headers: {
					referer: 'https://example.test/login?token=made-up',
					cookie: 'session=made-up',
					Authorization: 'Bearer made-up',
					'x-api-key': 'made-up',
					'user-agent': 'test',
				},
			},
		}
		expect(config.beforeSend(event)).toEqual({
			message: 'boom',
			release: 'r1',
			fingerprint: ['f1'],
			exception: { values: [{ type: 'Error', value: 'boom' }] },
			request: {
				method: 'GET',
				url: 'https://example.test/welcome',
				headers: {
					referer: 'https://example.test/login',
					'user-agent': 'test',
				},
			},
		})
	})

	it('cuts address queries out of the error text and everything attached', () => {
		const text = 'request to https://example.test/v3?api_secret=made-up failed'
		const safe = 'request to https://example.test/v3 failed'
		const stacktrace = { frames: [{ filename: 'app:///a.js?v=1' }] }
		const cause = { message: text, cause: { message: text } }
		const event = {
			message: text,
			logentry: { message: text, params: [text] },
			exception: {
				values: [
					{ type: 'FetchError', value: text, stacktrace },
					{ type: 'Error', value: 'Really? Yes' },
				],
			},
			extra: { error: cause, list: [text], count: 2 },
			contexts: { Error: { cause }, runtime: { name: 'node' } },
		}
		const safeCause = { message: safe, cause: { message: safe } }
		expect(config.beforeSend(event)).toEqual({
			message: safe,
			logentry: { message: safe, params: [safe] },
			exception: {
				values: [
					{ type: 'FetchError', value: safe, stacktrace },
					{ type: 'Error', value: 'Really? Yes' },
				],
			},
			extra: { error: safeCause, list: [safe], count: 2 },
			contexts: { Error: { cause: safeCause }, runtime: { name: 'node' } },
		})
	})

	it.each([
		['GET /api/x?token=made-up failed', 'GET /api/x failed'],
		[
			"GET https://example.test/x?name=O'Made-up&token=made-up failed",
			'GET https://example.test/x failed',
		],
		[
			'GET https://example.test/x?name=Ann made&token=made-up failed',
			'GET https://example.test/x made failed',
		],
		['wss://live.example.test/x?token=made-up', 'wss://live.example.test/x'],
		[
			'connect mysql://admin:made-up?@db.example.test/app',
			'connect mysql://db.example.test/app',
		],
		[
			'https%3A%2F%2Fexample.test%2Fx%3Ftoken%3Dmade-up',
			'https%3A%2F%2Fexample.test%2Fx',
		],
		[
			'no user made-up@example.test or made-up%40example.test',
			'no user [email] or [email]',
		],
		['Really? Yes, 1 & 2 = 3', 'Really? Yes, 1 & 2 = 3'],
	])('cleans %s, wherever it is', (text, safe) => {
		const event = {
			message: text,
			tags: { address: text },
			exception: { values: [{ type: 'Error', value: text }] },
		}
		expect(config.beforeSend(event)).toEqual({
			message: safe,
			tags: { address: safe },
			exception: { values: [{ type: 'Error', value: safe }] },
		})
	})

	it('takes coupon codes out', () => {
		const code = `c5comp_${'a'.repeat(40)}`
		expect(
			config.beforeSend({ message: `no ${code}`, extra: { code } }),
		).toEqual({
			message: 'no [c5-comp-selector]',
			extra: { code: '[c5-comp-selector]' },
		})
	})

	it('still sends an error it has trouble with', () => {
		const text = 'request to https://example.test/v3?api_secret=made-up failed'
		const stacktrace = { frames: [{ filename: 'app:///a.js' }] }
		const odd = {
			event_id: 'e1',
			message: 42,
			request: { url: '/a?token=made-up', headers: null },
			exception: {
				values: [null, { type: 'Error', value: { url: text }, stacktrace }],
			},
		}
		expect(config.beforeSend(Object.freeze(odd))).toMatchObject({
			event_id: 'e1',
			request: { url: '/a', headers: {} },
			exception: {
				values: [
					null,
					{ value: { url: 'request to https://example.test/v3 failed' } },
				],
			},
		})
		const broken = {
			event_id: 'e1',
			exception: { values: [{ type: 'Error', value: text, stacktrace }] },
			get extra() {
				throw new Error('no')
			},
		}
		expect(config.beforeSend(broken)).toMatchObject({
			event_id: 'e1',
			exception: {
				values: [
					{
						type: 'Error',
						value: 'request to https://example.test/v3 failed',
						stacktrace,
					},
				],
			},
		})
	})

	it('is quick on long text without spaces', () => {
		const started = performance.now()
		for (const part of ['/', '?', 'a@', '://', '%2F', 'x']) {
			config.beforeSend({ message: part.repeat(200_000 / part.length) })
		}
		expect(performance.now() - started).toBeLessThan(2000)
	})

	it('does the same for objects made in another runtime, as on Edge', () => {
		const extra = runInNewContext(
			`({ error: { message: 'https://example.test/v3?token=made-up' }, list: ['https://example.test/?token=made-up'] })`,
		)
		expect(JSON.stringify(config.beforeSend({ extra }))).toBe(
			'{"extra":{"error":{"message":"https://example.test/v3"},"list":["https://example.test/"]}}',
		)
	})

	it('keeps no address query in the steps before an error', () => {
		if (name !== 'client') {
			expect(config.maxBreadcrumbs).toBe(0)
			return
		}
		const steps = [
			{
				category: 'fetch',
				data: { url: '/api?token=made-up', status_code: 500 },
			},
			{
				category: 'navigation',
				data: { from: '/a?token=made-up', to: '/b#made-up' },
			},
			{
				category: 'console',
				message: 'failed /api?token=made-up twice',
				data: { arguments: ['/api?token=made-up'], logger: 'console' },
			},
		].map(config.beforeBreadcrumb)
		expect(JSON.stringify(steps)).not.toContain('made-up')
		expect(steps).toMatchObject([
			{ data: { url: '/api', status_code: 500 } },
			{ data: { from: '/a', to: '/b' } },
			{ message: 'failed /api twice', data: { logger: 'console' } },
		])
	})
})
