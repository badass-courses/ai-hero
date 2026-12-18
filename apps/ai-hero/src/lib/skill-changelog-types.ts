export const SKILL_CHANGELOG_RESOURCE_TYPE = 'skill-changelog'
export const SKILL_CHANGELOG_SLUG_PREFIX = 'skills-changelog-'

type ChangelogFields = { body?: unknown; postType?: unknown; slug?: unknown }

/** Match the native and legacy post shapes read by the changelog renderer. */
export function isSkillChangelogResource(
	type: string,
	fields: ChangelogFields | null | undefined,
) {
	return (
		type === SKILL_CHANGELOG_RESOURCE_TYPE ||
		(type === 'post' &&
			(fields?.postType === SKILL_CHANGELOG_RESOURCE_TYPE ||
				(typeof fields?.slug === 'string' &&
					fields.slug.toLowerCase().startsWith(SKILL_CHANGELOG_SLUG_PREFIX))))
	)
}

/** Check both body writes and edits that turn stored content into a changelog. */
export function changelogBodyForUpdate({
	type,
	current,
	changes,
}: {
	type: string
	current: ChangelogFields | null | undefined
	changes: ChangelogFields
}): string | undefined {
	const next = { ...current, ...changes }
	if (
		typeof next.body === 'string' &&
		isSkillChangelogResource(type, next) &&
		('body' in changes || !isSkillChangelogResource(type, current))
	)
		return next.body
}
