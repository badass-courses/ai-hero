// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	captureFirstTouch,
	readFirstTouch,
	refreshGA4Identity,
} from './first-touch'

const DAY_MS = 24 * 60 * 60 * 1000
let jar: Map<string, string>
let writes: string[]

const visit = (path: string) =>
	window.history.replaceState(null, '', `https://www.aihero.dev${path}`)
const expiryOf = (write: string) =>
	new Date(write.match(/expires=([^;]+)/)![1]!).getTime()

beforeEach(() => {
	vi.useFakeTimers({ now: new Date('2026-12-21T12:00:00.000Z') })
	vi.stubEnv('NEXT_PUBLIC_GOOGLE_ANALYTICS', 'G-TEST1')
	jar = new Map()
	writes = []
	vi.spyOn(document, 'cookie', 'get').mockImplementation(() =>
		[...jar].map(([name, value]) => `${name}=${value}`).join('; '),
	)
	vi.spyOn(document, 'cookie', 'set').mockImplementation((write) => {
		writes.push(write)
		const [pair] = write.split('; ')
		const at = pair!.indexOf('=')
		jar.set(pair!.slice(0, at), pair!.slice(at + 1))
	})
	;(window as any).happyDOM?.setURL('https://www.aihero.dev/')
	visit('/')
})

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
})

const setGA4Cookies = (session: string) => {
	jar.set('_ga', 'GA1.1.123.456')
	jar.set('_ga_TEST1', `GS2.1.s${session}$o1$g1$t${session}$j60$l0$h0`)
}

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

	it('leaves ft_attr alone during login checkout', () => {
		setGA4Cookies('1766300000')
		captureFirstTouch()
		visit('/subscribe/error?reason=x')
		setGA4Cookies('1766310000')
		refreshGA4Identity()
		expect(readFirstTouch()?.ga_client_id).toBe('S.1766300000.123.456')
	})
})
