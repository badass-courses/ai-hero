import type { Metadata } from 'next'

type VisibilityFields =
	| { state?: string | null; visibility?: string | null }
	| null
	| undefined

/**
 * True when the public post or workshop route must 404 for everyone.
 *
 * Archived means retired, and private means the author chose owner-only.
 * Both used to render their full body to anonymous visitors (security desk
 * sec-041, 2026-11-21). These routes are static, so they cannot check who is
 * asking; authors keep seeing the resource in its editor.
 *
 * Drafts are not withheld here: unlisted drafts are delivered content for
 * published cohorts and pre-launch landing pages, and real readers reach
 * them by link. That decision sits with the Switchboard (sec-041).
 */
export function isWithheldFromPublicRoute(fields: VisibilityFields): boolean {
	return fields?.state === 'archived' || fields?.visibility === 'private'
}

/**
 * True when anyone with the URL may see an event, cohort or boss letter:
 * published, public or unlisted, and not deleted (security desk sec-072,
 * sec-074, sec-085). Stricter than `isWithheldFromPublicRoute`: a draft of one
 * of these isn't delivered content, so nobody is sent to it by link.
 */
export function isPubliclyViewable(
	resource:
		| { deletedAt?: Date | string | null; fields?: VisibilityFields }
		| null
		| undefined,
): boolean {
	const fields = resource?.fields
	return (
		!resource?.deletedAt &&
		fields?.state === 'published' &&
		(fields.visibility === 'public' || fields.visibility === 'unlisted')
	)
}

/** Search engines index only published resources. */
export function publicRouteRobots(
	fields: VisibilityFields,
): Metadata['robots'] | undefined {
	return fields?.state === 'published'
		? undefined
		: { index: false, follow: false }
}
