import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// Sentry gets errors only, without page address queries: no traces, no session
// replays. A fuller cleaner replaces this, and tracing comes back with it.
// Until then these settings have to stay.
const { init, replayIntegration } = vi.hoisted(() => ({
	init: vi.fn(),
	replayIntegration: vi.fn(),
}))
vi.mock('@sentry/nextjs', () => ({ init, replayIntegration }))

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
