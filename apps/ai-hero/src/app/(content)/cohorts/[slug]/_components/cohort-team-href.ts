export const SOFTWARE_FACTORIES_COHORT_ID = 'cohort-xdy1m'
export const SOFTWARE_FACTORIES_COHORT_SLUG =
	'software-factories-for-real-engineers-xdy1m'
export const SOFTWARE_FACTORIES_TEAM_FALLBACK_HREF =
	'/for-your-team#software-factories'

export function isSoftwareFactoriesCohort(cohort: {
	id?: string | null
	slug?: string | null
}): boolean {
	return (
		cohort.id === SOFTWARE_FACTORIES_COHORT_ID ||
		cohort.slug === SOFTWARE_FACTORIES_COHORT_SLUG
	)
}

/**
 * Resolves the team purchase destination for a cohort page rail.
 *
 * Uses the cohort's dedicated `/for-teams` story when authored in CMS, and
 * falls back to the always-open Software Factories section on `/for-your-team`
 * so closed individual enrollment never hides org seat checkout or invoices.
 */
export function cohortTeamOptionsHref(cohort: {
	id: string
	fields: { slug: string; forTeamsBody?: string | null }
}): string | undefined {
	if (cohort.fields.forTeamsBody) {
		return `/cohorts/${cohort.fields.slug}/for-teams`
	}
	if (isSoftwareFactoriesCohort({ id: cohort.id, slug: cohort.fields.slug })) {
		return SOFTWARE_FACTORIES_TEAM_FALLBACK_HREF
	}
	return undefined
}
