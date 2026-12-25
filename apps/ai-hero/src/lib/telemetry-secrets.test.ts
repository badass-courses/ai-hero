import type { ReadableSpan } from '@opentelemetry/sdk-trace-node'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
	dropAddressSecrets,
	dropSpanSecrets,
	dropTelemetrySecrets,
} from './telemetry-secrets'

const sentry = vi.hoisted(() => ({
	init: vi.fn(),
	replayIntegration: vi.fn(),
}))
vi.mock('@sentry/nextjs', () => sentry)

const KEY = 'made-up-key-7f3a'
const url = `https://provider.example.test/v3/tags?api_key=${KEY}&page=2&api_secret=${KEY}`
const safeUrl =
	'https://provider.example.test/v3/tags?api_key=[removed]&page=2&api_secret=[removed]'

const span = (fields: Partial<ReadableSpan> = {}) =>
	({
		name: 'fetch GET https://example.test/ok?page=2',
		kind: 2,
		attributes: { 'http.url': 'https://example.test/ok?page=2' },
		events: [],
		links: [],
		status: { code: 0 },
		spanContext: () => ({ traceId: 't', spanId: 's' }),
		...fields,
	}) as unknown as ReadableSpan

describe('dropAddressSecrets', () => {
	it.each([
		[url, safeUrl],
		[`?x-typesense-api-key=${KEY}`, '?x-typesense-api-key=[removed]'],
		[`api_secret=${KEY}`, 'api_secret=[removed]'],
		[`/a?access_token=${KEY}#top`, '/a?access_token=[removed]#top'],
		[`GET /a?token=${KEY} failed`, 'GET /a?token=[removed] failed'],
		[
			`/login?callbackUrl=%2Fwelcome%3Ftoken%3D${KEY}%26page%3D2`,
			'/login?callbackUrl=%2Fwelcome%3Ftoken%3D[removed]%26page%3D2',
		],
		['/a?email=reader%40example.test&b=1', '/a?email=[removed]&b=1'],
		[`code=${KEY}&state=1&key=${KEY}`, 'code=[removed]&state=1&key=[removed]'],
		[
			`/login?next=%2Fa%3Fcode%3D${KEY}%26email%3D${KEY}`,
			'/login?next=%2Fa%3Fcode%3D[removed]%26email%3D[removed]',
		],
	])('takes the value out of %s', (text, expected) => {
		expect(dropAddressSecrets(text)).toBe(expected)
	})

	it.each([
		'https://example.test/posts?q=api%20keys&page=2',
		'https://example.test/tokens/what-is-a-token',
		'/api/search?type=post&sort=newest',
		'the worker stopped with exit code=1',
	])('keeps %s as it is', (text) => {
		expect(dropAddressSecrets(text)).toBe(text)
	})

	it('stays quick on long text', () => {
		const started = performance.now()
		dropAddressSecrets('a-'.repeat(200_000))
		expect(performance.now() - started).toBeLessThan(1000)
	})
})

describe('dropSpanSecrets', () => {
	it('cleans the name, the attributes, the events, the links and the status', () => {
		const [safe] = dropSpanSecrets([
			span({
				name: `fetch GET ${url}`,
				attributes: { 'http.url': url, list: [url], 'http.status_code': 200 },
				events: [{ name: url, time: [0, 0], attributes: { url } }],
				links: [
					{
						context: { traceId: 't', spanId: 's', traceFlags: 1 },
						attributes: { url },
					},
				],
				status: { code: 2, message: `failed ${url}` },
			}),
		])
		expect(safe).toMatchObject({
			name: `fetch GET ${safeUrl}`,
			attributes: {
				'http.url': safeUrl,
				list: [safeUrl],
				'http.status_code': 200,
			},
			events: [{ name: safeUrl, attributes: { url: safeUrl } }],
			links: [{ attributes: { url: safeUrl } }],
			status: { code: 2, message: `failed ${safeUrl}` },
		})
		expect(safe?.kind).toBe(2)
		expect(safe?.spanContext()).toEqual({ traceId: 't', spanId: 's' })
	})

	it('passes a span with nothing to remove through untouched', () => {
		const plain = span()
		expect(dropSpanSecrets([plain])[0]).toBe(plain)
	})
})

describe('dropTelemetrySecrets', () => {
	it('cleans an object that appears twice or contains itself', () => {
		const shared = { url }
		const event: Record<string, unknown> = { a: shared, b: shared }
		event.self = event
		const safe = dropTelemetrySecrets(event)
		expect(safe.a).toEqual({ url: safeUrl })
		expect(safe.b).toEqual({ url: safeUrl })
		expect(safe.self).toBe(safe)
		expect(shared.url).toBe(url)
	})
})

describe('where telemetry leaves the app', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('cleans every error and transaction before Sentry gets it', async () => {
		await import('../../sentry.server.config')
		await import('../../sentry.edge.config')
		await import('../../sentry.client.config')
		expect(sentry.init).toHaveBeenCalledTimes(3)
		const event = {
			message: `failed ${url}`,
			request: { query_string: `api_secret=${KEY}` },
			breadcrumbs: [{ data: { url } }],
			spans: [{ description: `GET ${url}`, data: { 'http.url': url } }],
		}
		for (const [config] of sentry.init.mock.calls) {
			for (const send of [config.beforeSend, config.beforeSendTransaction]) {
				expect(JSON.stringify(send(event))).not.toContain(KEY)
				expect(send(event).spans[0].data['http.url']).toBe(safeUrl)
			}
		}
	})

	it('cleans every span before the trace exporter gets it', async () => {
		const exported = vi.fn()
		const processors: any[] = []
		vi.doMock('@opentelemetry/exporter-trace-otlp-http', () => ({
			OTLPTraceExporter: class {
				export = exported
			},
		}))
		vi.doMock('@opentelemetry/sdk-trace-node', () => ({
			BatchSpanProcessor: class {
				constructor(exporter: unknown) {
					processors.push(exporter)
				}
			},
			NodeTracerProvider: class {
				register() {}
			},
		}))
		vi.stubEnv('NEXT_RUNTIME', 'nodejs')
		vi.stubEnv('AXIOM_TOKEN', 'made-up')
		vi.stubEnv('AXIOM_DATASET', 'made-up')
		try {
			const { register } = await import('../instrumentation')
			await register()
			processors[0].export(
				[span({ name: `fetch GET ${url}` })],
				() => undefined,
			)
			expect(exported.mock.calls[0]?.[0][0].name).toBe(`fetch GET ${safeUrl}`)
		} finally {
			vi.unstubAllEnvs()
			globalThis.__aiHeroAxiomOtelRegistered = undefined
		}
	})
})
