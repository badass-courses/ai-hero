import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { discardCompReplayEvent } from './telemetry'

const sentry = vi.hoisted(() => ({
	init: vi.fn(),
	requestDataIntegration: vi.fn(),
	replayIntegration: vi.fn(),
}))
vi.mock('@sentry/nextjs', () => sentry)
beforeEach(() => {
	vi.stubEnv('AIH_COUPON_BATCH_ENABLED', '')
	delete process.env.AIH_COUPON_BATCH_ENABLED
})
afterEach(() => {
	vi.unstubAllEnvs()
})

it('passes normal flag-off Sentry errors, transactions and Replay frames through the installed hooks unchanged', async () => {
	await import('../../../sentry.server.config')
	await import('../../../sentry.edge.config')
	await import('../../../sentry.client.config')
	const normal = {
		request: {
			url: 'https://example.test/api/coursebuilder/redeem/coupon',
			data: { couponId: 'ordinary-free' },
		},
		extra: { state: new Map([['synthetic', 1]]) },
	}
	expect(sentry.init).toHaveBeenCalledTimes(3)
	for (const [config] of sentry.init.mock.calls) {
		expect(config.beforeSend(normal).extra).toStrictEqual(normal.extra)
		expect(config.beforeSendTransaction(normal)).toBe(normal)
		const captured = {
			request: {
				url: 'https://example.test/cohorts/c5',
				cookies: { 'aih-c5-comp': 'opaque-cookie-a', 'aih-c5-comp-redeem': 'opaque-cookie-b', other: 'ok' },
				headers: { Cookie: 'aih-c5-comp=opaque-cookie-a; other=ok; aih-c5-comp-redeem=opaque-cookie-b' },
			},
		}
		const result = config.beforeSendTransaction(captured)
		expect(result.request.cookies).toEqual({ other: 'ok' })
		expect(result.request.headers.Cookie).toBe('other=ok')
		expect(config.beforeSend(captured).request).toEqual({
			method: undefined,
			url: 'https://example.test/cohorts/c5',
			headers: {},
		})
	}
	const replay = discardCompReplayEvent
	const normalFrame = {
		type: 4,
		data: { href: 'https://example.test/cohorts/c5?code=normal' },
	}
	expect(replay(normalFrame)).toBe(normalFrame)
	expect(
		replay({
			...normalFrame,
			data: { href: `https://example.test/?code=c5comp_${'a'.repeat(40)}` },
		}),
	).toBeNull()
})
