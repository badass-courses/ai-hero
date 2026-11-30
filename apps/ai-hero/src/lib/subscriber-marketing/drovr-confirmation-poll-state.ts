import { z } from 'zod'

const PREFIX = 'ai-hero:drovr-signup-confirmation-metrics'
export const DROVR_CONFIRMATION_HOLD_KEY = `${PREFIX}:retry-at`
export const DROVR_CONFIRMATION_STREAK_KEY = `${PREFIX}:zero-evidence-streak`
export const DROVR_CONFIRMATION_COVERAGE_KEY = `${PREFIX}:coverage`
export const DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY = `${PREFIX}:coverage:backfill`
export const DROVR_CONFIRMATION_RECENT_CURSOR = `${PREFIX}:cursor:recent`
export const DROVR_CONFIRMATION_BACKFILL_CURSOR = `${PREFIX}:cursor:backfill`
export const QUARTER_MS = 15 * 60_000
// 50 GETs at 1.5s each fit in 90s. The Inngest route has maxDuration=800s
// (src/app/api/inngest/route.ts); that backstops an in-flight DB/Redis call.
export const POLL_BUDGET_MS = 90_000
export const RECENT_READ_CAP = 40
export const BACKFILL_READ_CAP = 10
const DAY_MS = 86_400_000

export const confirmationHold = z.object({
	retryAt: z.number().finite(),
	failures: z.number().int().positive(),
})
export type ConfirmationHold = z.infer<typeof confirmationHold>
export const confirmationCoverage = z.object({
	completedThrough: z.string().datetime(),
})

export function confirmationQuarterKey(now: number) {
	return `${PREFIX}:served-quarter:${Math.floor(now / QUARTER_MS)}`
}

export function confirmationWindowOf(end: Date) {
	const today = new Date(end)
	today.setUTCHours(0, 0, 0, 0)
	return {
		from: new Date(today.getTime() - 30 * DAY_MS).toISOString(),
		through: end.toISOString(),
	}
}

export function nextConfirmationHold(
	now: number,
	prior: ConfirmationHold | undefined,
	retryAt?: number,
): ConfirmationHold {
	const failures = Math.min(5, (prior?.failures ?? 0) + 1)
	return {
		failures,
		retryAt:
			retryAt === undefined
				? now + Math.min(4 * 60 * 60_000, QUARTER_MS * 2 ** (failures - 1))
				: Math.max(now + 1_000, retryAt),
	}
}

export function confirmationZeroEvidenceStreak(
	previous: number,
	counts: { read: number; confirmed: number; duplicates: number },
) {
	return counts.read > 0 && counts.confirmed + counts.duplicates === 0
		? previous + 1
		: 0
}

export function describeConfirmationCoverage(args: {
	end: Date
	coverage: z.infer<typeof confirmationCoverage> | undefined
	backfillCoverage?: z.infer<typeof confirmationCoverage>
	hold: ConfirmationHold | undefined
	now?: number
}) {
	const end = args.end.toISOString()
	const available = args.coverage?.completedThrough
	const coveredThrough =
		available && available < end ? available : available ? end : null
	const provisionalDay = coveredThrough ? new Date(coveredThrough) : null
	provisionalDay?.setUTCHours(0, 0, 0, 0)
	const retryAt =
		args.hold && args.hold.retryAt > (args.now ?? Date.now())
			? new Date(args.hold.retryAt).toISOString()
			: null
	return {
		asOf: end,
		coveredThrough,
		provisionalFrom:
			provisionalDay?.toISOString() ?? confirmationWindowOf(args.end).from,
		allProvisional: !coveredThrough,
		retryAt,
		backfillCoveredBefore: args.backfillCoverage?.completedThrough ?? null,
		historicalBackfillProvisional:
			!args.backfillCoverage ||
			args.backfillCoverage.completedThrough <
				confirmationWindowOf(args.end).from,
		confirmationBasis:
			'Confirmed form evidence when read, including stopped contacts whose form evidence remains; provider timestamp or DOI request day.',
	}
}
