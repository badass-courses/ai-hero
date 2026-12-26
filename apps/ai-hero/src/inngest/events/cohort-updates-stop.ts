export const COHORT_UPDATES_STOP_REQUESTED_EVENT =
	'email-preferences/cohort-updates-stop-requested' as const

/**
 * Somebody pressed "Stop these emails" on a cohort unsubscribe link. It has an
 * event of its own, apart from the preference change, because that one stops
 * all marketing mail and reads a key it doesn't know as the newsletter.
 *
 * `email` is set only when the page verified the link against the directory.
 */
export type CohortUpdatesStopRequested = {
	name: typeof COHORT_UPDATES_STOP_REQUESTED_EVENT
	data: {
		kitSubscriberId: string
		shKit: string
		requestedAt: string
		email?: string
	}
}
