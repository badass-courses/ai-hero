import { describe, expect, it } from 'vitest'

import {
	decodeGA4Identity,
	encodeGA4Identity,
	ga4SessionCookieName,
	parseGA4ClientId,
	parseGA4SessionId,
} from './ga4-identity'

describe('GA4 cookies', () => {
	it.each([
		['GA1.1.12345.67890', '12345.67890'],
		['GA1.2.12345.67890', '12345.67890'],
		['GA1.1-2.12345.67890', '12345.67890'],
		['12345.67890', '12345.67890'],
		['not-a-ga-client-id', undefined],
		['', undefined],
		[null, undefined],
	])('reads the client id from %s', (cookie, expected) => {
		expect(parseGA4ClientId(cookie)).toBe(expected)
	})

	it.each([
		['GS1.1.1766300000.3.1.1766300100.0.0.0', '1766300000'],
		['GS2.1.s1766300000$o3$g1$t1766300100$j60$l0$h0', '1766300000'],
		['GS2.1.s1766300000', '1766300000'],
		['GS2.1.o3$g1', undefined],
		['GS1.1.17663abc.3', undefined],
		['garbage', undefined],
		[null, undefined],
	])('reads the session id from %s', (cookie, expected) => {
		expect(parseGA4SessionId(cookie)).toBe(expected)
	})

	it.each([
		['G-ABC123', '_ga_ABC123'],
		[' G-ABC123\n', '_ga_ABC123'],
		['AW-123', undefined],
		[undefined, undefined],
	])('names the session cookie for %s', (id, expected) => {
		expect(ga4SessionCookieName(id)).toBe(expected)
	})
})

describe('GA4 identity string', () => {
	it.each([
		{ clientId: '123.456', sessionId: '1766300000' },
		{ clientId: '123.456' },
	])('round-trips %o', (identity) => {
		expect(decodeGA4Identity(encodeGA4Identity(identity))).toEqual(identity)
	})

	it('reads raw _ga values stored by older cookies', () => {
		expect(decodeGA4Identity('GA1.1.123.456')).toEqual({ clientId: '123.456' })
	})

	it('returns nothing for an unusable value instead of making one up', () => {
		expect(decodeGA4Identity(undefined)).toBeUndefined()
		expect(
			decodeGA4Identity('00000000-0000-4000-8000-000000000000'),
		).toBeUndefined()
	})

	it('keeps the client id where the previous parser reads it', () => {
		const parts = encodeGA4Identity({
			clientId: '123.456',
			sessionId: '1766300000',
		}).split('.')
		expect(`${parts[2]}.${parts[3]}`).toBe('123.456')
	})
})
