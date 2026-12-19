import { afterEach, describe, expect, it, vi } from 'vitest'
import { getNewsletterEngagedReaders } from './newsletter-engaged-readers'
import { drovrReaderFixture } from './__fixtures__/newsletter-engaged-readers'
import realDefault from './__fixtures__/drovr-engaged-7-30-90.json'
import realReordered from './__fixtures__/drovr-engaged-90-7-30.json'

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('@/server/logger', () => ({ log: { warn } }))

const env = {
	DROVR_SHADOW_INGEST_URL: 'https://drovr.test/events',
	DROVR_API_KEY_ORG_AIHERO: 'fixture-only',
}
afterEach(() => {
	vi.unstubAllGlobals()
	warn.mockClear()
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

	// Both captures preserve the real wire shape and order. Tenant and live counts
	// are redacted in these public fixtures.
	it.each([
		{ fixture: realDefault, requested: [7, 30, 90] },
		{ fixture: realReordered, requested: [90, 7, 30] },
		{ fixture: realReordered, requested: [7, 30, 90] },
	])(
		'decodes a captured Drovr reply for request order $requested',
		async ({ fixture, requested }) => {
			fixtureFetch(fixture)
			const data = await getNewsletterEngagedReaders({
				env,
				windows: requested,
			})
			expect(data).toMatchObject({
				asOf: fixture.asOf,
				tenantId: fixture.tenantId,
				coverage: { ...fixture.coverage, source: 'drovr' },
				windows: requested.map((days) => {
					const row = fixture.windows.find((window) => window.days === days)!
					return {
						...row,
						current: { ...row.current, source: 'drovr' },
						prior: { ...row.prior, source: 'drovr' },
					}
				}),
			})
			expect(warn).not.toHaveBeenCalled()
		},
	)

	it('isolates malformed coverage and a bad prior count; logs only field names', async () => {
		const fixture = drovrReaderFixture()
		const [week, month, quarter] = fixture.windows
		fixtureFetch({
			...fixture,
			coverage: {
				...fixture.coverage,
				coverageStart: 'private-provider-value',
			},
			windows: [
				week,
				{
					...month,
					prior: { ...month!.prior, readers: 'private-provider-value' },
				},
				quarter,
			],
		})
		const data = await getNewsletterEngagedReaders({ env })
		expect(data?.coverage).toMatchObject({
			status: 'unknown',
			coverageStart: null,
		})
		expect(data?.windows).toMatchObject([
			{ days: 7, current: { readers: 12 }, prior: { readers: 7 } },
			{
				days: 30,
				current: { readers: 35 },
				prior: { status: 'unknown', readers: null, reason: expect.any(String) },
			},
			{
				days: 90,
				current: { readers: 95, partial: true },
				prior: { readers: 90, partial: true },
			},
		])
		expect(warn.mock.calls).toEqual([
			[
				'analytics.engaged-readers.invalid-field',
				{ field: 'coverage.coverageStart' },
			],
			['analytics.engaged-readers.invalid-field', { field: 'prior.readers' }],
		])
		expect(JSON.stringify(data)).not.toContain('private-provider-value')
	})

	it('keeps the timestamp on a section that explicitly reports unknown', async () => {
		const fixture = drovrReaderFixture([7])
		fixtureFetch({
			...fixture,
			windows: [
				{
					...fixture.windows[0],
					current: { status: 'unknown', asOf: fixture.asOf },
				},
			],
		})
		const data = await getNewsletterEngagedReaders({ env, windows: [7] })
		expect(data?.windows[0]).toMatchObject({
			current: { status: 'unknown', asOf: fixture.asOf, readers: null },
			prior: { status: 'known', readers: 7 },
		})
		expect(warn).not.toHaveBeenCalled()
	})

	it('marks a missing and duplicate window unknown without affecting the remaining window', async () => {
		fixtureFetch(drovrReaderFixture([7, 30, 30]))
		const data = await getNewsletterEngagedReaders({ env })
		expect(data?.windows).toMatchObject([
			{ days: 7, current: { readers: 12 }, prior: { readers: 7 } },
			{ days: 30, current: { readers: null }, prior: { readers: null } },
			{ days: 90, current: { readers: null }, prior: { readers: null } },
		])
		expect(warn).toHaveBeenCalledWith(
			'analytics.engaged-readers.invalid-field',
			{ field: 'windows.days' },
		)
	})
})
