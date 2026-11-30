import { inngest } from '@/inngest/inngest.server'
import { parseDrovrSignupDeliveryConfig } from '@/lib/subscriber-marketing/drovr-doi-signup'
import { readDrovrListStateOutcome } from '@/lib/subscriber-marketing/drovr-list-state'
import {
	drovrConfirmationCursor,
	observeDrovrSignupConfirmations,
} from '@/lib/subscriber-marketing/drovr-signup-confirmation-metrics.server'
import { redis } from '@/server/redis-client'
import {
	SKILLS_CONFIRMATION_DAILY_CRON,
	SKILLS_CONFIRMATION_POLL_CRON,
	skillsConfirmationTierOf,
} from './skills-newsletter-confirmation-reconciler'

const BACKOFF_KEY = 'ai-hero:drovr-signup-confirmation-metrics:retry-at'

export const drovrSignupConfirmationMetrics = inngest.createFunction(
	{
		id: 'drovr-signup-confirmation-metrics',
		name: 'Drovr Signup Confirmation Metrics',
		concurrency: 1,
		// The next scheduled page retries unknowns by rotation, not by burst.
		retries: 0,
	},
	[
		{ cron: SKILLS_CONFIRMATION_POLL_CRON },
		{ cron: SKILLS_CONFIRMATION_DAILY_CRON },
	],
	async ({ event, step, logger }) => {
		const tier = skillsConfirmationTierOf(event)
		return step.run('record-drovr-signup-confirmations', async () => {
			const config = parseDrovrSignupDeliveryConfig({
				DROVR_API_BASE_URL: process.env.DROVR_API_BASE_URL,
				DROVR_SHADOW_INGEST_URL: process.env.DROVR_SHADOW_INGEST_URL,
				DROVR_API_KEY_ORG_AIHERO: process.env.DROVR_API_KEY_ORG_AIHERO,
			})
			if (!config) {
				logger.error('subscriber_funnel.drovr_signup_metrics_unconfigured', {
					tier,
					reason: 'missing-drovr-list-state-config',
				})
				return { status: 'unconfigured' }
			}
			const retryAt = await redis.get<number>(BACKOFF_KEY)
			if (retryAt !== null && retryAt > Date.now()) {
				logger.info('subscriber_funnel.drovr_signup_metrics_backoff', {
					tier,
					retryAt,
				})
				return { status: 'backoff', retryAt }
			}
			const cursorKey = `ai-hero:drovr-signup-confirmation-metrics:cursor:${tier}`
			const saved = drovrConfirmationCursor.safeParse(
				await redis.get(cursorKey),
			)
			const receipt = await observeDrovrSignupConfirmations({
				tier,
				cursor: saved.success ? saved.data : null,
				onSubjectError: (failure) =>
					logger.warn('subscriber_funnel.drovr_signup_metrics_subject_failed', {
						tier,
						...failure,
					}),
				to: new Date(event.ts ?? Date.now()).toISOString(),
				read: (contactId) => readDrovrListStateOutcome({ contactId }, config),
			})
			if (receipt.retryAt !== null && receipt.retryAt > Date.now())
				await redis.set(BACKOFF_KEY, receipt.retryAt, {
					px: Math.max(1, receipt.retryAt - Date.now()),
				})
			if (receipt.cursor) await redis.set(cursorKey, receipt.cursor)
			else await redis.del(cursorKey)
			const { cursor: _cursor, ...summary } = receipt
			if (receipt.counts?.confirmed === 0 && receipt.counts.unavailable > 0)
				logger.error('subscriber_funnel.drovr_signup_metrics_zero_facts', {
					tier,
					...summary,
				})
			logger.info('subscriber_funnel.drovr_signup_metrics_observed', {
				tier,
				...summary,
			})
			return receipt
		})
	},
)
