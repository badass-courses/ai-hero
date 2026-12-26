import { COHORT_UPDATES_STOPPED_KIT_TAG_ID } from '@/coursebuilder/email-preferences'
import { db } from '@/db'
import { env } from '@/env.mjs'
import { COHORT_UPDATES_STOP_REQUESTED_EVENT } from '@/inngest/events/cohort-updates-stop'
import { inngest } from '@/inngest/inngest.server'
import { applyCohortUpdatesStop } from '@/lib/cohort-updates-stop'
import {
	validateKitPreferenceIdentity,
	verifyKitPreferenceLinkLocally,
} from '@/lib/email-preferences'
import { DrizzleCaptureMarketingRepository } from '@/lib/subscriber-marketing/drizzle-capture-repository'
import { createKitUnsubscriber } from '@/lib/subscriber-marketing/drovr-list-unsubscribe'
import { writeCohortUpdatesStoppedContactEvent } from '@/lib/subscriber-marketing/lifecycle-contact-events'
import { log } from '@/server/logger'

/**
 * Finishes "Stop these emails" from a cohort unsubscribe link. Each piece is
 * its own step, so a Kit outage retries only the tag.
 */
export const applyCohortUpdatesStopFunction = inngest.createFunction(
	{
		id: 'apply-cohort-updates-stop',
		name: 'Apply Cohort Updates Stop',
		retries: 10,
	},
	{ event: COHORT_UPDATES_STOP_REQUESTED_EVENT },
	async ({ event, step }) => {
		const { kitSubscriberId, shKit, requestedAt } = event.data
		const link = {
			subscriberId: kitSubscriberId,
			shKit,
			source: 'unsubscribe-link',
			route: '/unsubscribed',
		} as const

		const result = await applyCohortUpdatesStop(event.data, {
			verify: () =>
				step.run('verify link against the directory', async () => {
					const verification = await verifyKitPreferenceLinkLocally(link)
					// Throw inside the step so a retry reads again instead of
					// replaying a memoized outage.
					if (
						verification.status === 'unverifiable' &&
						verification.reason === 'directory-unavailable'
					) {
						throw new Error('Contact directory unavailable')
					}
					return verification
				}),
			verifyWithKit: () =>
				step.run('verify link with Kit', async () => {
					const subscriber = await validateKitPreferenceIdentity(link)
					return subscriber?.email_address ?? null
				}),
			record: (email) =>
				step.run('record cohort updates stop', async () => {
					const { counts } = await writeCohortUpdatesStoppedContactEvent({
						repository: new DrizzleCaptureMarketingRepository(db),
						row: { email, kitSubscriberId, occurredAt: requestedAt },
					})
					return { written: counts.written, skipped: counts.skippedByReason }
				}),
			tagInKit: (email) =>
				step.run('tag in Kit', async () => {
					const tag = createKitUnsubscriber({
						apiKey: env.KIT_V4_API_KEY ?? process.env.CONVERTKIT_V4_API_KEY,
						tagId: COHORT_UPDATES_STOPPED_KIT_TAG_ID,
					})
					if (!tag) throw new Error('Kit key missing for cohort updates stop')
					return tag({ email, kitSubscriberId })
				}),
		})

		const fields = { kitSubscriberId, ...result }
		// drovr hears of the stop through the tag, so without one only we know.
		if (result.status === 'applied' && result.kitTag === 'not-in-kit') {
			await log.warn('email-preferences.cohort-updates-stop.untagged', fields)
		} else {
			await log.info('email-preferences.cohort-updates-stop.applied', fields)
		}
		return result
	},
)
