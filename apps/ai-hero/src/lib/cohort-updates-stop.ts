import type { CohortUpdatesStopRequested } from '@/inngest/events/cohort-updates-stop'

import {
	preferenceLinkEmail,
	type PreferenceLinkDeps,
	type PreferenceLinkEmail,
} from './email-preference-change'
import type { PreferenceLinkVerification } from './email-preferences-local'
import type { DrovrListState } from './subscriber-marketing/drovr-list-state'

type StopData = CohortUpdatesStopRequested['data']

/**
 * The page side of "Stop these emails" on a cohort link. Like every other
 * opt-out it always lands: a link nobody can check right now is queued for the
 * job to check, and only a tampered one is refused. Only a failure to queue
 * throws, so nobody sees a false "done".
 */
export async function acceptCohortUpdatesStop(
	args: {
		verification: PreferenceLinkVerification
		subscriberId: string
		shKit: string
	},
	deps: { queue: (data: StopData) => Promise<unknown>; now?: () => Date },
): Promise<{ status: 'accepted' | 'rejected' }> {
	const { verification } = args
	if (verification.status === 'invalid') return { status: 'rejected' }
	await deps.queue({
		kitSubscriberId: args.subscriberId,
		shKit: args.shKit,
		requestedAt: (deps.now?.() ?? new Date()).toISOString(),
		...(verification.status === 'verified'
			? { email: verification.subscriber.email_address }
			: {}),
	})
	return { status: 'accepted' }
}

/**
 * The job side: our own record of the press, then the Kit tag, which is what
 * drovr turns into its stop for cohort mail. Both are safe to repeat. It has
 * no way to stop anything else.
 */
export async function applyCohortUpdatesStop<Tag>(
	data: StopData,
	deps: PreferenceLinkDeps & {
		record: (email: string) => Promise<unknown>
		tagInKit: (email: string) => Promise<Tag>
	},
): Promise<
	| { status: 'applied'; verifiedBy: 'page' | 'directory' | 'kit'; kitTag: Tag }
	| Extract<PreferenceLinkEmail, { status: 'dropped' }>
> {
	const link = await preferenceLinkEmail(data.email, deps)
	if (link.status === 'dropped') return link
	await deps.record(link.email)
	const kitTag = await deps.tagInKit(link.email)
	return { status: 'applied', verifiedBy: link.verifiedBy, kitTag }
}

/** drovr's own scope for the newsletter, which goes out as one campaign. */
const NEWSLETTER_SCOPE = 'course:aihero-nl-newest'

/**
 * Whether we can tell somebody they are on the newsletter. drovr has to know
 * them as signed up with nothing stopping it, and our own records must not
 * hold a newsletter opt-out drovr hasn't heard about yet.
 */
export function knownOnNewsletter(
	list: DrovrListState | null,
	local: { known: boolean; subscribed?: boolean } | undefined,
): boolean {
	return (
		list?.state === 'confirmed' &&
		!list.stops.some(
			({ scope }) => scope === 'all' || scope === NEWSLETTER_SCOPE,
		) &&
		local?.known === true &&
		local.subscribed === true
	)
}
