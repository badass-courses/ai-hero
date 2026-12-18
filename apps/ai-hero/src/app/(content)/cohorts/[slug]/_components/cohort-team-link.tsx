import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'

const SOFTWARE_FACTORIES_COHORT_ID = 'cohort-xdy1m'
const SOFTWARE_FACTORIES_COHORT_SLUG =
	'software-factories-for-real-engineers-xdy1m'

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
	if (
		cohort.id === SOFTWARE_FACTORIES_COHORT_ID ||
		cohort.fields.slug === SOFTWARE_FACTORIES_COHORT_SLUG
	) {
		return '/for-your-team#software-factories'
	}
	return undefined
}

/**
 * The rail's way to the cohort's team page, for the states that have no
 * pricing card to carry it. When seats are on sale the card offers the same
 * destination as its own "Buy for your team" button, so this row stays out.
 */
export const CohortTeamLink = ({
	href,
	children = 'Buying for a team? Seats and invoices',
}: {
	href: string
	children?: React.ReactNode
}) => (
	<Link
		href={href}
		className="hover:bg-foreground/[0.04] flex items-center justify-between border-t px-5 py-4 text-sm font-semibold transition-colors"
	>
		{children}
		<ArrowUpRight className="size-4" aria-hidden="true" />
	</Link>
)
