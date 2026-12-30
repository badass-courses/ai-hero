import { inngest } from '@/inngest/inngest.server'
import { getConfirmationRedis } from '@/lib/subscriber-marketing/drovr-confirmation-redis.server'
import { parseDrovrSignupDeliveryConfig } from '@/lib/subscriber-marketing/drovr-doi-signup'
import { readDrovrListStateOutcome } from '@/lib/subscriber-marketing/drovr-list-state'
import {
	BACKFILL_READ_CAP,
	CONFIRMATION_RECHECK_DELAY_MS,
	CONFIRMATION_TERMINAL_AGE_MS,
	confirmationCoverage,
	confirmationHold,
	confirmationQuarterKey,
	confirmationRefusalSample,
	confirmationTerminalBefore,
	confirmationUnavailableStreak,
	confirmationWindowOf,
	confirmationZeroEvidenceStreak,
	DROVR_CONFIRMATION_BACKFILL_CURSOR,
	DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY,
	DROVR_CONFIRMATION_COVERAGE_KEY,
	DROVR_CONFIRMATION_HOLD_KEY,
	DROVR_CONFIRMATION_RECENT_CURSOR,
	DROVR_CONFIRMATION_RECHECK_KEY,
	DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY,
	DROVR_CONFIRMATION_REFUSAL_SAMPLE_SIZE,
	DROVR_CONFIRMATION_REFUSAL_SAMPLE_TTL_MS,
	DROVR_CONFIRMATION_STREAK_KEY,
	DROVR_CONFIRMATION_UNAVAILABLE_STREAK_KEY,
	drovrConfirmationMetricsEnabled,
	nextConfirmationHold,
	PERMANENT_REFUSAL_ATTEMPT_LIMIT,
	POLL_BUDGET_MS,
	QUARTER_MS,
	RECENT_READ_CAP,
	RECHECK_READ_CAP,
} from '@/lib/subscriber-marketing/drovr-confirmation-poll-state'
import {
	confirmationPositionSchema,
	ConfirmationScanReadError,
	drovrConfirmationCursor,
	observeDrovrSignupConfirmations,
} from '@/lib/subscriber-marketing/drovr-signup-confirmation-metrics.server'
import { repeatSignupKey } from '@/lib/subscriber-marketing/signup-confirmation-rechecks.server'
import { SKILLS_CONFIRMATION_POLL_CRON } from './skills-newsletter-confirmation-reconciler'

// Prefix raw members so the SDK cannot reinterpret malformed JSON that ZREM
// must receive verbatim.
const READ_DUE_RECHECKS = `
local rows = redis.call('ZRANGE', KEYS[1], 0, ARGV[1], 'BYSCORE', 'LIMIT', 0, ARGV[2])
for i, row in ipairs(rows) do rows[i] = 'raw:' .. row end
return rows
`

type ObserverInput = Parameters<typeof observeDrovrSignupConfirmations>[0]
type Logger = Pick<Console, 'info' | 'warn' | 'error'>

class PollRedisError extends Error {
	constructor(readonly phase: string) {
		super(`Confirmation poll Redis failure: ${phase}`)
	}
}

async function useRedis<T>(phase: string, work: () => T | Promise<T>) {
	try {
		return await work()
	} catch {
		throw new PollRedisError(phase)
	}
}

function sumCounts<T extends string>(
	a: Partial<Record<T, number>>,
	b: Partial<Record<T, number>>,
): Partial<Record<T, number>> {
	const sum = { ...a }
	for (const key in b) sum[key] = (sum[key] ?? 0) + (b[key] ?? 0)
	return sum
}

export async function runDrovrSignupConfirmationMetrics(
	logger: Logger,
	database?: ObserverInput['database'],
) {
	if (!drovrConfirmationMetricsEnabled()) return { status: 'disabled' }
	const config = parseDrovrSignupDeliveryConfig({
		DROVR_API_BASE_URL: process.env.DROVR_API_BASE_URL,
		DROVR_SHADOW_INGEST_URL: process.env.DROVR_SHADOW_INGEST_URL,
		DROVR_API_KEY_ORG_AIHERO: process.env.DROVR_API_KEY_ORG_AIHERO,
	})
	if (!config) {
		logger.error('subscriber_funnel.drovr_signup_metrics_unconfigured', {
			reason: 'missing-drovr-list-state-config',
		})
		return { status: 'unconfigured' }
	}

	const now = Date.now()
	let recoveryRetryAt: number | undefined
	try {
		const redis = await useRedis('connect', getConfirmationRedis)
		const savedHold = confirmationHold.safeParse(
			await useRedis('read-hold', () => redis.get(DROVR_CONFIRMATION_HOLD_KEY)),
		)
		const hold = savedHold.success ? savedHold.data : undefined
		if (hold && hold.retryAt > now) {
			logger.info('subscriber_funnel.drovr_signup_metrics_backoff', {
				retryAt: hold.retryAt,
			})
			return { status: 'backoff', retryAt: hold.retryAt }
		}

		// One claim per wall quarter. Allow the 1.5s HTTP timeout at its end.
		const deadline = Math.min(
			now + POLL_BUDGET_MS,
			(Math.floor(now / QUARTER_MS) + 1) * QUARTER_MS - 1_500,
		)
		if (
			now >= deadline ||
			(await useRedis('claim-quarter', () =>
				redis.set(confirmationQuarterKey(now), 1, {
					nx: true,
					px: 2 * QUARTER_MS,
				}),
			)) !== 'OK'
		)
			return { status: 'quarter-already-served' }

		// Arm recovery before any DB/GET work. Even if Redis is unreachable when
		// a later operation fails, the next invocation observes this shared hold.
		const recovery = nextConfirmationHold(now, hold)
		recovery.retryAt = Math.max(recovery.retryAt, deadline + QUARTER_MS)
		const holdOptions = (retryAt: number) => ({
			px: Math.max(1, retryAt - Date.now() + 86_400_000),
		})
		await useRedis('arm-recovery', () =>
			redis.set(
				DROVR_CONFIRMATION_HOLD_KEY,
				recovery,
				holdOptions(recovery.retryAt),
			),
		)
		recoveryRetryAt = recovery.retryAt

		const [
			savedRecent,
			savedBackfill,
			savedStreak,
			savedUnavailableStreak,
			savedBackfillCoverage,
			savedRefusalSample,
		] = await useRedis('read-progress', () =>
			redis.mget<unknown[]>(
				DROVR_CONFIRMATION_RECENT_CURSOR,
				DROVR_CONFIRMATION_BACKFILL_CURSOR,
				DROVR_CONFIRMATION_STREAK_KEY,
				DROVR_CONFIRMATION_UNAVAILABLE_STREAK_KEY,
				DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY,
				DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY,
			),
		)
		const recentCursor = drovrConfirmationCursor.safeParse(savedRecent)
		const backfillCursor = drovrConfirmationCursor.safeParse(savedBackfill)
		const window =
			(recentCursor.success && recentCursor.data.window) ||
			confirmationWindowOf(new Date(now))
		const to = new Date(now).toISOString()
		const terminalBefore = confirmationTerminalBefore(now)
		const completedBackfill = confirmationCoverage.safeParse(
			savedBackfillCoverage,
		)
		const backfillThrough =
			(backfillCursor.success && backfillCursor.data.window?.through) ||
			terminalBefore
		const pendingProgress: (() => Promise<void>)[] = []
		const blockedPages = new Map<string, NonNullable<ObserverInput['cursor']>>()
		const checkpoint =
			(
				cursorKey: string,
				coverageKey: string,
				completedThrough: string,
			): NonNullable<ObserverInput['onPage']> =>
			async (cursor, refusal) => {
				if (cursor && refusal) {
					// Commit this blocked cursor together with the refusal hold.
					blockedPages.set(cursorKey, cursor)
					return
				}
				pendingProgress.push(() =>
					useRedis('save-page', async () => {
						if (cursor) await redis.set(cursorKey, cursor)
						else
							await redis
								.multi()
								.set(coverageKey, { completedThrough })
								.del(cursorKey)
								.exec()
					}),
				)
			}
		const outcomes: boolean[] = []
		const read = async (contactId: string) => {
			const index = outcomes.push(false) - 1
			const state = await readDrovrListStateOutcome({ contactId }, config)
			if (
				'unavailable' in state &&
				(state.httpStatus === 400 ||
					state.httpStatus === 404 ||
					state.httpStatus === 422)
			)
				outcomes[index] = true
			return state
		}
		const warn =
			(
				tier: 'recent' | 'backfill',
			): NonNullable<ObserverInput['onSubjectError']> =>
			(failure) =>
				logger.warn('subscriber_funnel.drovr_signup_metrics_subject_failed', {
					tier,
					...failure,
				})
		const due = await useRedis('read-rechecks', () =>
			redis.eval<[number, number], string[]>(
				READ_DUE_RECHECKS,
				[DROVR_CONFIRMATION_RECHECK_KEY],
				[now, RECHECK_READ_CAP],
			),
		)
		const invalidMembers: string[] = []
		const expiredRepeats: { member: string; contactId: string }[] = []
		const rechecks = due.flatMap((member) => {
			const encoded = member.slice('raw:'.length)
			const repeat = encoded.startsWith('repeat:')
			const payload = repeat ? encoded.slice('repeat:'.length) : encoded
			const separator = payload.indexOf('|')
			const position = confirmationPositionSchema.safeParse(
				separator < 0
					? null
					: {
							requestedAt: payload.slice(0, separator),
							id: payload.slice(separator + 1),
						},
			)
			if (
				!position.success ||
				(!repeat && position.data.requestedAt < terminalBefore)
			) {
				invalidMembers.push(encoded)
				return []
			}
			const end =
				Date.parse(position.data.requestedAt) + CONFIRMATION_TERMINAL_AGE_MS
			const expires = end + 3 * 86_400_000
			if (repeat && now >= expires) {
				expiredRepeats.push({ member: encoded, contactId: position.data.id })
				return []
			}
			// XX cannot resurrect a recheck replaced by a newer submission.
			// Defer failures immediately, even if a provider hold skips pending progress.
			const reschedule = async (score: number) => {
				await useRedis('reschedule-recheck', () =>
					redis.zadd(
						DROVR_CONFIRMATION_RECHECK_KEY,
						{ xx: true },
						{ score, member: encoded },
					),
				)
			}
			const tomorrow = now + CONFIRMATION_RECHECK_DELAY_MS
			const defer = () =>
				reschedule(repeat ? Math.min(tomorrow, expires) : tomorrow)
			const complete = async (retry: boolean) => {
				pendingProgress.push(async () => {
					// A delayed poll still owes one last read after the window closes.
					if (repeat && retry && now < end)
						return reschedule(Math.min(tomorrow, end))
					await useRedis('complete-recheck', () =>
						redis.zrem(DROVR_CONFIRMATION_RECHECK_KEY, encoded),
					)
				})
			}
			return [{ position: position.data, repeat, complete, defer }]
		})
		for (const { member, contactId } of expiredRepeats) {
			const removed = await useRedis('expire-repeat', () =>
				redis.zrem(DROVR_CONFIRMATION_RECHECK_KEY, member),
			)
			if (removed)
				logger.warn('subscriber_funnel.drovr_signup_metrics_repeat_expired', {
					contactId,
				})
		}
		if (invalidMembers.length > 0)
			await useRedis('prune-rechecks', () =>
				redis.zrem(DROVR_CONFIRMATION_RECHECK_KEY, ...invalidMembers),
			)
		// One failure sample across rechecks, head, sweep and backfill.
		const health = { reads: 0, failures: 0, consecutiveTimeoutsOr5xx: 0 }
		const repeatSignupAt = async (contactId: string) => {
			const value = await useRedis('read-repeat-date', () =>
				redis.get(repeatSignupKey(contactId)),
			)
			return typeof value === 'string' ? value : undefined
		}
		const recent = await observeDrovrSignupConfirmations({
			health,
			repeatSignupAt,
			database,
			rechecks,
			onUnconfirmed: async ({ requestedAt, id }) => {
				const score = Date.parse(requestedAt) + CONFIRMATION_RECHECK_DELAY_MS
				if (score > Date.now())
					await useRedis('schedule-recheck', () =>
						redis.zadd(
							DROVR_CONFIRMATION_RECHECK_KEY,
							{ nx: true },
							{ score, member: `${requestedAt}|${id}` },
						),
					)
			},
			tier: 'recent',
			terminalBefore,
			to,
			deadline,
			maxReads: RECENT_READ_CAP,
			cursor: recentCursor.success ? recentCursor.data : null,
			read,
			onSubjectError: warn('recent'),
			onPage: checkpoint(
				DROVR_CONFIRMATION_RECENT_CURSOR,
				DROVR_CONFIRMATION_COVERAGE_KEY,
				window.through,
			),
		})
		const backfill =
			!recent.refusal && Date.now() < deadline
				? await observeDrovrSignupConfirmations({
						database,
						tier: 'daily',
						health,
						repeatSignupAt,
						to,
						deadline,
						maxReads: BACKFILL_READ_CAP,
						terminalBefore,
						backfillBefore: backfillThrough,
						backfillAfter: completedBackfill.success
							? completedBackfill.data.completedThrough
							: undefined,
						cursor: backfillCursor.success ? backfillCursor.data : null,
						read,
						onSubjectError: warn('backfill'),
						onPage: checkpoint(
							DROVR_CONFIRMATION_BACKFILL_CURSOR,
							DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY,
							backfillThrough,
						),
					})
				: null
		const refusal = recent.refusal ?? backfill?.refusal
		const previousSample =
			confirmationRefusalSample.safeParse(savedRefusalSample)
		const sample = [
			...(previousSample.success ? previousSample.data : []),
			...outcomes,
		].slice(-DROVR_CONFIRMATION_REFUSAL_SAMPLE_SIZE)
		const permanentRefusals = outcomes.filter(Boolean).length
		const sampledPermanentRefusals = sample.filter(Boolean).length
		if (outcomes.length) {
			await useRedis('save-refusal-sample', () =>
				redis.set(DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY, sample, {
					px: DROVR_CONFIRMATION_REFUSAL_SAMPLE_TTL_MS,
				}),
			)
		}
		const systemicPermanentRefusals =
			(outcomes.length >= 10 && permanentRefusals * 2 > outcomes.length) ||
			(permanentRefusals > 0 &&
				sample.length >= 10 &&
				sampledPermanentRefusals * 2 > sample.length)
		const permanentRefusalBackoffs = hold?.permanentRefusalBackoffs ?? 0
		const refusalSummary = {
			providerReads: outcomes.length,
			permanentRefusals,
			sampledReads: sample.length,
			sampledPermanentRefusals,
		}
		if (
			systemicPermanentRefusals &&
			(refusal ||
				permanentRefusalBackoffs + 1 < PERMANENT_REFUSAL_ATTEMPT_LIMIT)
		) {
			// Only this branch carries the count, and it never moves the cursors.
			// Global refusals use their own hold and never spend this budget.
			const next = {
				...nextConfirmationHold(Date.now(), hold, refusal?.retryAt),
				...(refusal
					? {}
					: { permanentRefusalBackoffs: permanentRefusalBackoffs + 1 }),
			}
			logger.error(
				'subscriber_funnel.drovr_signup_metrics_permanent_refusal_backoff',
				{ ...refusalSummary, retryAt: next.retryAt },
			)
			await useRedis('hold-permanent-refusals', () =>
				redis.set(DROVR_CONFIRMATION_HOLD_KEY, next, holdOptions(next.retryAt)),
			)
			return { status: 'permanent-refusal-backoff', retryAt: next.retryAt }
		}
		for (const save of pendingProgress) await save()
		if (systemicPermanentRefusals) {
			logger.error(
				'subscriber_funnel.drovr_signup_metrics_permanent_refusal_advanced',
				{
					...refusalSummary,
					permanentRefusalBackoffs,
					skippedUnavailable: permanentRefusals,
				},
			)
		}
		const counts = { ...recent.counts }
		if (backfill)
			for (const key of Object.keys(counts) as (keyof typeof counts)[])
				counts[key] += backfill.counts[key]
		const unavailableByReason = sumCounts(
			recent.unavailableByReason,
			backfill?.unavailableByReason ?? {},
		)
		const streak = confirmationZeroEvidenceStreak(
			typeof savedStreak === 'number' ? savedStreak : 0,
			counts,
		)
		const unavailableStreak = confirmationUnavailableStreak(
			typeof savedUnavailableStreak === 'number' ? savedUnavailableStreak : 0,
			counts,
		)
		await useRedis('finish-poll', async () => {
			const progress = redis.multi()
			for (const [key, cursor] of blockedPages) progress.set(key, cursor)
			if (refusal) {
				const next = nextConfirmationHold(Date.now(), hold, refusal.retryAt)
				progress.set(
					DROVR_CONFIRMATION_HOLD_KEY,
					next,
					holdOptions(next.retryAt),
				)
			} else progress.del(DROVR_CONFIRMATION_HOLD_KEY)
			await progress
				.set(DROVR_CONFIRMATION_STREAK_KEY, streak)
				.set(DROVR_CONFIRMATION_UNAVAILABLE_STREAK_KEY, unavailableStreak)
				.exec()
		})
		const summary = {
			counts,
			unavailableByReason,
			consecutiveZeroEvidencePolls: streak,
			consecutiveUnavailablePolls: unavailableStreak,
		}
		const attempted = counts.read + counts.unavailableBeforeRead > 0
		if (attempted && unavailableStreak >= 3)
			logger.error(
				'subscriber_funnel.drovr_signup_metrics_zero_evidence',
				summary,
			)
		else if (attempted && streak >= 3)
			logger.warn('subscriber_funnel.drovr_signup_metrics_zero_facts', summary)
		logger.info('subscriber_funnel.drovr_signup_metrics_observed', summary)
		return summary
	} catch (error) {
		if (error instanceof ConfirmationScanReadError) {
			// The recovery hold was armed before querying. Leave it to expire
			// without modifying the last saved cursor or claiming coverage.
			const retryAt = recoveryRetryAt ?? null
			logger.warn('subscriber_funnel.drovr_signup_metrics_database_backoff', {
				phase: 'scan-select',
				retryAt,
			})
			return { status: 'database-backoff', retryAt }
		}
		if (!(error instanceof PollRedisError)) throw error
		// An in-flight request may have committed before losing its response;
		// paired state is transactional. Never advance another page after this.
		logger.warn('subscriber_funnel.drovr_signup_metrics_redis_backoff', {
			phase: error.phase,
			retryAt: recoveryRetryAt ?? null,
		})
		return { status: 'redis-backoff', retryAt: recoveryRetryAt ?? null }
	}
}

export const drovrSignupConfirmationMetrics = inngest.createFunction(
	{
		id: 'drovr-signup-confirmation-metrics',
		name: 'Drovr Signup Confirmation Metrics',
		concurrency: 1,
		retries: 0,
	},
	[{ cron: SKILLS_CONFIRMATION_POLL_CRON }],
	async ({ step, logger }) =>
		step.run('record-drovr-signup-confirmations', () =>
			runDrovrSignupConfirmationMetrics(logger),
		),
)
