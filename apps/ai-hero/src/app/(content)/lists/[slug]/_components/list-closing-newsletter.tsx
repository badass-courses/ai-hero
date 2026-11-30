import { isOnEmailList } from '@/lib/cta-gating'
import { signupSurveyAvailableOnServer } from '@/lib/signup-survey/availability.server'
import {
	getSubscriberForGating,
	hasKnownReaderIdentity,
} from '@/lib/subscriber-gate'

import { ListNewsletterCell } from './list-newsletter-cell'
import { ListNewsletterForm } from './list-newsletter-form'

/**
 * "Keep learning" — the second cell of the overview's closing two-up.
 *
 * Suspended by the page so a list route keeps its prerendered shell: this is
 * the only part of the page that depends on who is reading, and awaiting that
 * in the page body took the whole route out of static generation.
 *
 * The client cell renders nothing for a subscriber without an open survey;
 * the section's `auto-fit` grid then gives the
 * remaining cell the full row. The page used to close by offering someone who
 * subscribed months ago a form to subscribe again.
 */
export async function ListClosingNewsletter() {
	// Same reasoning as `PostClosingNewsletter`: a Suspense fallback covers
	// pending, not rejected, so an exception here would escape to the route's
	// error boundary and trade the whole overview for one cell of it. Degrade to
	// showing the ask instead.
	let subscriber = null
	try {
		subscriber = await getSubscriberForGating()
	} catch {
		subscriber = null
	}

	const subscribed = isOnEmailList(subscriber)
	// Keep the island in the same position when a cookie write refreshes the
	// server gate. Its client state decides whether an open survey stays visible.
	return (
		<ListNewsletterForm
			subscribed={subscribed}
			inlineSurvey={!subscribed && (await signupSurveyAvailableOnServer())}
			knownIdentity={!subscribed && (await hasKnownReaderIdentity(subscriber))}
		/>
	)
}

/**
 * Holds the cell's shape while the reader is resolved — same surface, same
 * padding, same three blocks at the same heights, so the real form arriving
 * moves nothing for the majority who are not yet subscribed.
 */
export function ListNewsletterCellSkeleton() {
	return (
		<ListNewsletterCell>
			<div aria-hidden className="flex animate-pulse flex-col gap-4">
				<div className="bg-foreground/10 h-3 w-28 rounded-[4px]" />
				<div className="bg-foreground/10 h-6 w-3/4 max-w-[22ch] rounded-[4px]" />
				<div className="flex w-full max-w-[460px] flex-col gap-3">
					<div className="flex flex-col gap-3 desk:flex-row">
						<div className="bg-foreground/10 h-12 w-full rounded-[9px] desk:h-11" />
						<div className="bg-foreground/10 h-12 w-full rounded-[9px] desk:h-11" />
					</div>
					<div className="bg-foreground/10 h-12 w-full rounded-[9px] desk:h-11" />
					<div className="bg-foreground/10 h-3 w-44 rounded-[4px]" />
				</div>
			</div>
		</ListNewsletterCell>
	)
}
