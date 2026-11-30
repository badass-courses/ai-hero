import { inngest } from '@/inngest/inngest.server'
import { parseDrovrSignupDeliveryConfig } from '@/lib/subscriber-marketing/drovr-doi-signup'
import { readDrovrListStateOutcome } from '@/lib/subscriber-marketing/drovr-list-state'
import {
	BACKFILL_READ_CAP,
	CONFIRMATION_RECHECK_DELAY_MS,
	confirmationHold,
	confirmationQuarterKey,
	confirmationWindowOf,
	confirmationZeroEvidenceStreak,
	DROVR_CONFIRMATION_BACKFILL_CURSOR,
	DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY,
	DROVR_CONFIRMATION_COVERAGE_KEY,
	DROVR_CONFIRMATION_HOLD_KEY,
	DROVR_CONFIRMATION_RECENT_CURSOR,
	DROVR_CONFIRMATION_STREAK_KEY,
	DROVR_CONFIRMATION_RECHECK_KEY,
	drovrConfirmationMetricsEnabled,
	nextConfirmationHold,
	RECHECK_READ_CAP,
	POLL_BUDGET_MS,
	QUARTER_MS,
	RECENT_READ_CAP,
} from '@/lib/subscriber-marketing/drovr-confirmation-poll-state'
import {
	confirmationPositionSchema,
	drovrConfirmationCursor,
	observeDrovrSignupConfirmations,
} from '@/lib/subscriber-marketing/drovr-signup-confirmation-metrics.server'
import { redis } from '@/server/redis-client'
import { SKILLS_CONFIRMATION_POLL_CRON } from './skills-newsletter-confirmation-reconciler'

// Prefix the raw Redis members on the way out so the REST SDK cannot
// reinterpret malformed JSON members. ZREM needs the exact stored bytes.
const READ_DUE_RECHECKS = `
local rows = redis.call('ZRANGE', KEYS[1], 0, ARGV[1], 'BYSCORE', 'LIMIT', 0, ARGV[2])
for i, row in ipairs(rows) do rows[i] = 'raw:' .. row end
return rows
`

function sumCounts<T extends string>(
	a: Partial<Record<T, number>>,
	b: Partial<Record<T, number>>,
): Partial<Record<T, number>> {
	const sum = { ...a }
	for (const key in b) sum[key] = (sum[key] ?? 0) + (b[key] ?? 0)
	return sum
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
		step.run('record-drovr-signup-confirmations', async () => {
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
			const savedHold = confirmationHold.safeParse(
				await redis.get(DROVR_CONFIRMATION_HOLD_KEY),
			)
			const hold = savedHold.success ? savedHold.data : undefined
			if (hold && hold.retryAt > now) {
				logger.info('subscriber_funnel.drovr_signup_metrics_backoff', {
					retryAt: hold.retryAt,
				})
				return { status: 'backoff', retryAt: hold.retryAt }
			}
			// One claim per wall-clock quarter, even on duplicate cron or queued runs.
			// Do not start a GET in the last 1.5s of the quarter (the GET's deadline).
			const deadline = Math.min(
				now + POLL_BUDGET_MS,
				(Math.floor(now / QUARTER_MS) + 1) * QUARTER_MS - 1_500,
			)
			if (
				now >= deadline ||
				(await redis.set(confirmationQuarterKey(now), 1, {
					nx: true,
					px: 2 * QUARTER_MS,
				})) !== 'OK'
			)
				return { status: 'quarter-already-served' }
			const [savedRecent, savedBackfill, savedStreak] = await redis.mget<
				unknown[]
			>(
				DROVR_CONFIRMATION_RECENT_CURSOR,
				DROVR_CONFIRMATION_BACKFILL_CURSOR,
				DROVR_CONFIRMATION_STREAK_KEY,
			)
			const recentCursor = drovrConfirmationCursor.safeParse(savedRecent)
			const backfillCursor = drovrConfirmationCursor.safeParse(savedBackfill)
			const window =
				(recentCursor.success && recentCursor.data.window) ||
				confirmationWindowOf(new Date(now))
			const to = new Date(now).toISOString()
			const saveCursor = async (
				key: string,
				cursor: Parameters<typeof observeDrovrSignupConfirmations>[0]['cursor'],
			) => {
				if (cursor) await redis.set(key, cursor)
				else await redis.del(key)
			}
			const read = (contactId: string) =>
				readDrovrListStateOutcome({ contactId }, config)
			const warn =
				(
					tier: 'recent' | 'backfill',
				): NonNullable<
					Parameters<
						typeof observeDrovrSignupConfirmations
					>[0]['onSubjectError']
				> =>
				(failure) =>
					logger.warn('subscriber_funnel.drovr_signup_metrics_subject_failed', {
						tier,
						...failure,
					})
			const due = await redis.eval<[number, number], string[]>(
				READ_DUE_RECHECKS,
				[DROVR_CONFIRMATION_RECHECK_KEY],
				[now, RECHECK_READ_CAP],
			)
			const invalidMembers: string[] = []
			const rechecks = due.flatMap((member) => {
				const encoded = member.slice('raw:'.length)
				const separator = encoded.indexOf('|')
				const position = confirmationPositionSchema.safeParse(
					separator < 0
						? null
						: {
								requestedAt: encoded.slice(0, separator),
								id: encoded.slice(separator + 1),
							},
				)
				if (!position.success) {
					invalidMembers.push(encoded)
					return []
				}
				const complete = async () => {
					await redis.zrem(DROVR_CONFIRMATION_RECHECK_KEY, encoded)
				}
				return [{ position: position.data, complete }]
			})
			if (invalidMembers.length > 0)
				await redis.zrem(DROVR_CONFIRMATION_RECHECK_KEY, ...invalidMembers)
			const recent = await observeDrovrSignupConfirmations({
				rechecks,
				onUnconfirmed: async ({ requestedAt, id }) => {
					const score = Date.parse(requestedAt) + CONFIRMATION_RECHECK_DELAY_MS
					if (score > Date.now())
						await redis.zadd(
							DROVR_CONFIRMATION_RECHECK_KEY,
							{ nx: true },
							{ score, member: `${requestedAt}|${id}` },
						)
				},
				tier: 'recent',
				to,
				deadline,
				maxReads: RECENT_READ_CAP,
				cursor: recentCursor.success ? recentCursor.data : null,
				read,
				onSubjectError: warn('recent'),
				onPage: async (cursor) => {
					if (!cursor)
						await redis.set(DROVR_CONFIRMATION_COVERAGE_KEY, {
							completedThrough: window.through,
						})
					await saveCursor(DROVR_CONFIRMATION_RECENT_CURSOR, cursor)
				},
			})
			const backfill =
				!recent.refusal && Date.now() < deadline
					? await observeDrovrSignupConfirmations({
							tier: 'daily',
							to,
							deadline,
							maxReads: BACKFILL_READ_CAP,
							backfillBefore: window.from,
							cursor: backfillCursor.success ? backfillCursor.data : null,
							read,
							onSubjectError: warn('backfill'),
							onPage: async (cursor) => {
								if (!cursor)
									await redis.set(DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY, {
										completedThrough:
											(backfillCursor.success &&
												backfillCursor.data.window?.through) ||
											window.from,
									})
								await saveCursor(DROVR_CONFIRMATION_BACKFILL_CURSOR, cursor)
							},
						})
					: null
			const refusal = recent.refusal ?? backfill?.refusal
			const counts = { ...recent.counts }
			if (backfill)
				for (const key of Object.keys(counts) as (keyof typeof counts)[])
					counts[key] += backfill.counts[key]
			const unavailableByReason = sumCounts(
				recent.unavailableByReason,
				backfill?.unavailableByReason ?? {},
			)
			if (refusal) {
				// TTL outlives the bounded hold, so consecutive refusals survive expiry of the wait.
				const next = nextConfirmationHold(Date.now(), hold, refusal.retryAt)
				await redis.set(DROVR_CONFIRMATION_HOLD_KEY, next, {
					px: Math.max(1, next.retryAt - Date.now() + 86_400_000),
				})
			} else if (hold && counts.read > 0) {
				await redis.del(DROVR_CONFIRMATION_HOLD_KEY)
			}
			const streak = confirmationZeroEvidenceStreak(
				typeof savedStreak === 'number' ? savedStreak : 0,
				counts,
			)
			await redis.set(DROVR_CONFIRMATION_STREAK_KEY, streak)
			const summary = {
				counts,
				unavailableByReason,
				consecutiveZeroEvidencePolls: streak,
			}
			const attempted = counts.read + counts.unavailableBeforeRead > 0
			if (attempted && streak >= 3)
				logger.error(
					'subscriber_funnel.drovr_signup_metrics_zero_evidence',
					summary,
				)
			else if (attempted && counts.confirmed + counts.duplicates === 0)
				logger.warn(
					'subscriber_funnel.drovr_signup_metrics_zero_facts',
					summary,
				)
			logger.info('subscriber_funnel.drovr_signup_metrics_observed', summary)
			return summary
		}),
)
