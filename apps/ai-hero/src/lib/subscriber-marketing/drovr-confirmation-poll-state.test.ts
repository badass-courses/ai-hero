import { expect, it } from 'vitest'
import { describeConfirmationCoverage } from './drovr-confirmation-poll-state'

it('marks the entire requested window provisional before the first saved completion or when state is unavailable', () => {
	const end = new Date('2026-11-29T08:02:00.000Z')
	const coverage = describeConfirmationCoverage({
		end,
		coverage: undefined,
		hold: undefined,
	})
	expect(coverage).toMatchObject({
		asOf: end.toISOString(),
		coveredThrough: null,
		provisionalFrom: '2026-10-30T00:00:00.000Z',
		allProvisional: true,
		historicalBackfillProvisional: true,
	})
})

it('derives the provisional day and backfill coverage from saved watermarks and exposes an active hold', () => {
	const end = new Date('2026-11-29T08:02:00.000Z')
	const coverage = describeConfirmationCoverage({
		end,
		coverage: { completedThrough: '2026-11-27T17:30:00.000Z' },
		backfillCoverage: { completedThrough: '2026-10-30T00:00:00.000Z' },
		hold: { retryAt: end.getTime() + 60_000, failures: 1 },
		now: end.getTime(),
	})
	expect(coverage).toMatchObject({
		coveredThrough: '2026-11-27T17:30:00.000Z',
		provisionalFrom: '2026-11-27T00:00:00.000Z',
		allProvisional: false,
		historicalBackfillProvisional: false,
		retryAt: '2026-11-29T08:03:00.000Z',
	})
})
