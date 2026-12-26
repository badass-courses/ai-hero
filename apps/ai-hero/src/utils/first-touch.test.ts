// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createCheckoutLoginHandoffEnvelope } from '@/lib/checkout-login-handoff'
import { TIDY_ADDRESS_BOOTSTRAP } from '@/lib/tidy-address'

import {
	captureFirstTouch,
	GA4_HOLD_MS,
	readFirstTouch,
	refreshGA4Identity,
} from './first-touch'

const DAY_MS = 24 * 60 * 60 * 1000
let jar: Map<string, string>
let expiries: Map<string, number>
let writes: string[]

new Function(TIDY_ADDRESS_BOOTSTRAP)()

const visit = (path: string) =>
	window.history.replaceState(null, '', `https://www.aihero.dev${path}`)
const expiryOf = (write: string) =>
	new Date(write.match(/expires=([^;]+)/)![1]!).getTime()

beforeEach(() => {
	vi.useFakeTimers({ now: new Date('2026-12-21T12:00:00.000Z') })
	vi.stubEnv('NEXT_PUBLIC_GOOGLE_ANALYTICS', 'G-TEST1')
	jar = new Map()
	expiries = new Map()
	writes = []
	vi.spyOn(document, 'cookie', 'get').mockImplementation(() =>
		[...jar]
			.filter(([name]) => (expiries.get(name) ?? Infinity) > Date.now())
			.map(([name, value]) => `${name}=${value}`).join('; '),
	)
	vi.spyOn(document, 'cookie', 'set').mockImplementation((write) => {
		writes.push(write)
		const [pair] = write.split('; ')
		const at = pair!.indexOf('=')
		jar.set(pair!.slice(0, at), pair!.slice(at + 1))
		expiries.set(pair!.slice(0, at), expiryOf(write))
	})
	;(window as any).happyDOM?.setURL('https://www.aihero.dev/')
	visit('/')
})

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
	Reflect.deleteProperty(document, 'referrer')
})

const setGA4Cookies = (session: string) => {
	jar.set('_ga', 'GA1.1.123.456')
	jar.set('_ga_TEST1', `GS2.1.s${session}$o1$g1$t${session}$j60$l0$h0`)
}

describe('what ft_attr keeps of an address', () => {
	const own = 'https://www.aihero.dev'

	it('leaves out what is personal, and keeps campaigns and ad clicks', () => {
		Object.defineProperty(document, 'referrer', {
			configurable: true,
			value: `${own}/unsubscribe?t=c1.a.b&utm_source=mail`,
		})
		visit(
			'/team-invoice/confirm/c1.a.b?code=d&who=a%40example.test&utm_source=ad&gclid=1&ref=x',
		)
		captureFirstTouch()
		expect(readFirstTouch()).toMatchObject({
			utm_source: 'ad',
			click_ids: { gclid: '1' },
			referrer: `${own}/unsubscribe?utm_source=mail`,
			landing_path: '/team-invoice/confirm/removed',
		})
		expect(readFirstTouch()?.params).toEqual({
			utm_source: 'ad',
			gclid: '1',
			ref: 'x',
		})
	})

	describe('from before', () => {
		const old = {
			utm_source: 'ad',
			referrer: 'https://search.example/?code=1',
			landing_path: '/welcome',
			params: { purchaseId: 'p', utm_source: 'ad', note: 'a b&c=d' },
			captured_at: '2026-12-01T00:00:00.000Z',
			expires_at: '2027-03-01T00:00:00.000Z',
		}
		const clean = { ...old, params: { utm_source: 'ad', note: 'a b&c=d' } }
		beforeEach(() => {
			jar.set('ft_attr', encodeURIComponent(JSON.stringify(old)))
		})

		it('is cleaned on the next visit and lasts no longer', () => {
			captureFirstTouch()
			expect(readFirstTouch()).toEqual(clean)
			expect(expiryOf(writes.at(-1)!)).toBe(Date.parse(old.expires_at))
			captureFirstTouch()
			expect(writes).toHaveLength(1)
		})

		it('waits while a login checkout can be retried', () => {
			visit('/subscribe/verify-login?productId=x')
			captureFirstTouch()
			expect(readFirstTouch()).toEqual(old)
			vi.setSystemTime(Date.now() + GA4_HOLD_MS + 1000)
			visit('/')
			captureFirstTouch()
			expect(readFirstTouch()).toEqual(clean)
		})
	})
})

describe('GA4 identity in ft_attr', () => {
	it('captures the client and session when gtag has already run', () => {
		setGA4Cookies('1766300000')
		captureFirstTouch()
		expect(readFirstTouch()?.ga_client_id).toBe('S.1766300000.123.456')
	})

	it('ignores the session cookie of another property', () => {
		jar.set('_ga', 'GA1.1.123.456')
		jar.set('_ga_OTHER', 'GS2.1.s1766300000$o1')
		captureFirstTouch()
		expect(readFirstTouch()?.ga_client_id).toBe('123.456')
	})

	it('fills in cookies gtag sets after the first capture', () => {
		captureFirstTouch()
		expect(readFirstTouch()?.ga_client_id).toBeUndefined()
		setGA4Cookies('1766300000')
		refreshGA4Identity()
		expect(readFirstTouch()?.ga_client_id).toBe('S.1766300000.123.456')
	})

	it('moves to a later session, keeping first-touch data and expiry', () => {
		visit('/skills?utm_source=google&gclid=abc')
		setGA4Cookies('1766300000')
		captureFirstTouch()
		const first = readFirstTouch()!
		const firstExpiry = expiryOf(writes.at(-1)!)

		vi.setSystemTime(Date.now() + 30 * DAY_MS)
		visit('/cohorts')
		setGA4Cookies('1768892000')
		refreshGA4Identity()

		expect(readFirstTouch()).toEqual({
			...first,
			ga_client_id: 'S.1768892000.123.456',
		})
		expect(expiryOf(writes.at(-1)!)).toBe(firstExpiry)
	})

	it('does not write when nothing changed or no first touch exists', () => {
		setGA4Cookies('1766300000')
		refreshGA4Identity()
		expect(writes).toHaveLength(0)
		captureFirstTouch()
		refreshGA4Identity()
		expect(writes).toHaveLength(1)
	})

	it('keeps a stored identity when the GA4 cookies are gone', () => {
		setGA4Cookies('1766300000')
		captureFirstTouch()
		jar.delete('_ga')
		refreshGA4Identity()
		expect(readFirstTouch()?.ga_client_id).toBe('S.1766300000.123.456')
	})

	describe('during a login checkout, whose retries reuse a Stripe key', () => {
		beforeEach(() => {
			visit('/cohorts?utm_source=google')
			setGA4Cookies('1766300000')
			captureFirstTouch()
			visit('/subscribe/verify-login?productId=x')
			refreshGA4Identity()
			setGA4Cookies('1766310000')
		})

		it('leaves ft_attr alone on the checkout pages', () => {
			const before = jar.get('ft_attr')
			visit('/subscribe/error?reason=x')
			refreshGA4Identity()
			expect(jar.get('ft_attr')).toBe(before)
		})

		it('leaves the identity alone in other tabs until the handoff is dead', () => {
			vi.setSystemTime(Date.now() + GA4_HOLD_MS - 1000)
			visit('/cohorts?utm_source=google')
			refreshGA4Identity()
			captureFirstTouch()
			expect(readFirstTouch()?.ga_client_id).toBe('S.1766300000.123.456')

			vi.setSystemTime(Date.now() + 2000)
			refreshGA4Identity()
			expect(readFirstTouch()?.ga_client_id).toBe('S.1766310000.123.456')
		})

		it('holds for longer than a handoff can be retried', () => {
			const { payload } = createCheckoutLoginHandoffEnvelope({
				secret: 'test',
				country: 'US',
				pppSelected: false,
				productId: 'x',
				quantity: 1,
			})
			expect(GA4_HOLD_MS).toBeGreaterThan(payload.expiresAt - payload.issuedAt)
		})
	})
})
