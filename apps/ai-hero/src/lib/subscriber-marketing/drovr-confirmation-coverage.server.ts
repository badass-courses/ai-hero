import { Redis } from '@upstash/redis'
import {
	confirmationCoverage,
	confirmationHold,
	describeConfirmationCoverage,
	DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY,
	DROVR_CONFIRMATION_COVERAGE_KEY,
	DROVR_CONFIRMATION_HOLD_KEY,
} from './drovr-confirmation-poll-state'

let coverageReader: Redis | undefined

/** A Redis incident must not turn a metrics read into an error or imply completeness. */
export async function readConfirmationCoverage(end: Date) {
	if (
		!(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL) ||
		!(process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN)
	)
		return describeConfirmationCoverage({
			end,
			coverage: undefined,
			hold: undefined,
		})
	let metadata: unknown[]
	try {
		coverageReader ??= Redis.fromEnv({
			signal: () => AbortSignal.timeout(750),
			retry: false,
		})
		metadata = await coverageReader.mget<unknown[]>(
			DROVR_CONFIRMATION_COVERAGE_KEY,
			DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY,
			DROVR_CONFIRMATION_HOLD_KEY,
		)
	} catch {
		metadata = []
	}
	const [recent, backfill, hold] = metadata
	const completedRecent = confirmationCoverage.safeParse(recent)
	const completedBackfill = confirmationCoverage.safeParse(backfill)
	const backoff = confirmationHold.safeParse(hold)
	return describeConfirmationCoverage({
		end,
		coverage: completedRecent.success ? completedRecent.data : undefined,
		backfillCoverage: completedBackfill.success
			? completedBackfill.data
			: undefined,
		hold: backoff.success ? backoff.data : undefined,
	})
}
