import { afterEach, describe, expect, it, vi } from 'vitest'
import { getNewsletterEngagedReaders } from './newsletter-engaged-readers'
import { drovrReaderFixture } from './newsletter-engaged-readers.fixtures'

const env = {
	DROVR_SHADOW_INGEST_URL: 'https://drovr.test/events',
	DROVR_API_KEY_ORG_AIHERO: 'fixture-only',
}
afterEach(() => {
	vi.unstubAllGlobals()
})

function fixtureFetch(payload: unknown) {
	const fetch = vi.fn().mockResolvedValue(Response.json(payload))
	vi.stubGlobal('fetch', fetch)
	return fetch
}

describe('newsletter engaged reader provider', () => {
	it('uses the signups path credentials and returns the three windows without changing counts or flags', async () => {
		const fixture = drovrReaderFixture()
		const fetch = fixtureFetch(fixture)
		const data = await getNewsletterEngagedReaders({ env })
		expect(fetch).toHaveBeenCalledWith(
			'https://drovr.test/engaged_readers',
			expect.objectContaining({
				method: 'POST',
				headers: expect.objectContaining({
					authorization: 'Bearer fixture-only',
				}),
				body: '{"windows":[7,30,90]}',
				redirect: 'error',
			}),
		)
		expect(data).toEqual({
			...fixture,
			coverage: { ...fixture.coverage, source: 'drovr' },
			windows: fixture.windows.map((row) => ({
				...row,
				current: { ...row.current, source: 'drovr' },
				prior: { ...row.prior, source: 'drovr' },
			})),
		})
	})

	it('keeps unknown coverage and prior count null while a measured zero remains zero', async () => {
		const fixture = drovrReaderFixture([7])
		const unknown = {
			status: 'unknown',
			asOf: null,
			reason: 'keep upstream diagnostics private',
		}
		fixtureFetch({
			...fixture,
			coverage: unknown,
			windows: [
				{
					days: 7,
					current: {
						...fixture.windows[0]!.current,
						readers: 0,
						contact: 'excluded',
					},
					prior: { ...unknown, readers: 123 },
				},
			],
		})
		const data = await getNewsletterEngagedReaders({ env, windows: [7] })
		expect(data?.coverage).toMatchObject({
			status: 'unknown',
			coverageStart: null,
			asOf: null,
			reason: expect.any(String),
		})
		expect(data?.windows[0]).toMatchObject({
			current: { status: 'known', readers: 0 },
			prior: {
				status: 'unknown',
				readers: null,
				partial: null,
				reason: expect.any(String),
			},
		})
		expect(JSON.stringify(data)).not.toMatch(
			/upstream diagnostics|contact|excluded|123/,
		)
	})

	it.each([403, 422, 503])(
		'does not manufacture counts on a Drovr %i',
		async (status) => {
			vi.stubGlobal(
				'fetch',
				vi.fn().mockResolvedValue(Response.json({ readers: 0 }, { status })),
			)
			expect(await getNewsletterEngagedReaders({ env })).toBeNull()
		},
	)

	it('does not manufacture counts on timeout', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockRejectedValue(new DOMException('Timed out', 'TimeoutError')),
		)
		expect(await getNewsletterEngagedReaders({ env })).toBeNull()
	})

	it('rejects a different tenant or an answer for different windows', async () => {
		fixtureFetch({ ...drovrReaderFixture(), tenantId: 'not-aihero' })
		expect(await getNewsletterEngagedReaders({ env })).toBeNull()
		fixtureFetch(drovrReaderFixture([30, 7, 90]))
		expect(await getNewsletterEngagedReaders({ env })).toBeNull()
	})
})
