import { SKILL_CHANGELOG_SLUG_PREFIX } from '@/lib/skill-changelog-types'

/**
 * Posts and lists are served at `/<slug>`, but two families also live at a
 * second URL with identical content, and Google was left to pick between them:
 *
 * - the skills list `skills-catalog` is the same page as `/skills`;
 * - a changelog post `skills-changelog-*` is the same entry as
 *   `/skills/skills-changelog-*` (the skills route is the owner: its
 *   breadcrumbs and Article JSON-LD already point there).
 *
 * The alias keeps working for existing links; it just declares the owner as
 * canonical and stays out of the sitemap and feed.
 */
export function canonicalPathForSlug(slug: string): string {
	if (slug === 'skills-catalog') return '/skills'
	if (slug.startsWith(SKILL_CHANGELOG_SLUG_PREFIX)) return `/skills/${slug}`
	return `/${slug}`
}

export function isAliasSlug(slug: string): boolean {
	return canonicalPathForSlug(slug) !== `/${slug}`
}
