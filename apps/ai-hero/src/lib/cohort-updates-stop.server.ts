import 'server-only'

import { env } from '@/env.mjs'
import { COHORT_UPDATES_STOP_REQUESTED_EVENT } from '@/inngest/events/cohort-updates-stop'
import {
	acceptCohortUpdatesStop,
	knownOnNewsletter,
} from '@/lib/cohort-updates-stop'
import { getLocalEmailPreferences } from '@/lib/email-preferences'
import type { PreferenceLinkVerification } from '@/lib/email-preferences-local'
import { parseDrovrSignupDeliveryConfig } from '@/lib/subscriber-marketing/drovr-doi-signup'
import { readDrovrListState } from '@/lib/subscriber-marketing/drovr-list-state'
import { log } from '@/server/logger'

/** Queues the press. See `apply-cohort-updates-stop` for what it does. */
export async function acceptKitLinkCohortUpdatesStop(args: {
	verification: PreferenceLinkVerification
	subscriberId: string
	shKit: string
}) {
	const result = await acceptCohortUpdatesStop(args, {
		queue: async (data) => {
			const { inngest } = await import('@/inngest/inngest.server')
			await inngest.send({ name: COHORT_UPDATES_STOP_REQUESTED_EVENT, data })
		},
	})
	await log.info('email-preferences.cohort-updates-stop.accepted', {
		kitSubscriberId: args.subscriberId,
		status: result.status,
		verified: args.verification.status === 'verified',
	})
	return result
}

/** The page waits this long to learn whether somebody gets the newsletter. */
const NEWSLETTER_READ_BUDGET_MS = 2500

/** False whenever we can't tell. */
export async function readKnownOnNewsletter(
	verification: PreferenceLinkVerification,
): Promise<boolean> {
	if (verification.status !== 'verified') return false
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			Promise.all([
				readDrovrListState(
					{ contactId: verification.subscriber.contactId },
					parseDrovrSignupDeliveryConfig(env),
				),
				getLocalEmailPreferences(verification),
			]).then(([list, local]) => knownOnNewsletter(list, local.newsletter)),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(() => resolve(false), NEWSLETTER_READ_BUDGET_MS)
			}),
		])
	} catch {
		return false
	} finally {
		clearTimeout(timer)
	}
}
