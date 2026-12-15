import type { Post, PostUpdate } from './posts'

/**
 * Field overrides applied on any post save to enforce github-source ownership,
 * shared by the CMS (`updatePost`) and REST (`writePostUpdateToDatabase`) paths.
 *
 * - Source set: the body is repo-owned, so keep the synced body (read-only in
 *   the CMS — edits here are ignored).
 * - Source cleared: release the body and clear the sync hash, so re-enabling the
 *   same source later triggers a fresh sync instead of a false "unchanged".
 *
 * An omitted `githubSource` key means "unchanged" (keep current); an explicit
 * null/empty means "cleared".
 */
export function githubSourceFieldOverrides(
	incomingFields: { githubSource?: string | null },
	currentPost: Post,
): Record<string, unknown> {
	const nextGithubSource = (
		'githubSource' in incomingFields
			? (incomingFields.githubSource ?? '')
			: (currentPost.fields.githubSource ?? '')
	).trim()

	return nextGithubSource
		? { body: currentPost.fields.body }
		: { githubSourceSha: null }
}

/**
 * A cover replaced through the editor/REST save paths is a hand-uploaded
 * image — the FAL pipeline bypasses these paths (pick-variant writes via the
 * adapter directly) and stamps `source: 'generated'` itself. A changed url
 * therefore always means 'uploaded'; an unchanged or absent cover keeps
 * whatever source it already carries, so the flag cannot drift.
 */
export function coverImageSourceOverride(
	incomingFields: PostUpdate['fields'],
	currentPost: Post,
): Record<string, unknown> {
	const incoming = incomingFields.coverImage
	if (!incoming?.url) return {}
	if (incoming.url !== currentPost.fields.coverImage?.url) {
		return { coverImage: { ...incoming, source: 'uploaded' } }
	}
	// Unchanged url: a caller resubmitting just { url, alt } (the REST API)
	// must not strip the stored label via the plain input.fields spread.
	return {
		coverImage: {
			...incoming,
			source: incoming.source ?? currentPost.fields.coverImage?.source,
		},
	}
}
