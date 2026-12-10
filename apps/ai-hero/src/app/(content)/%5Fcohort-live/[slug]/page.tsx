import type { ParsedUrlQuery } from 'querystring'
import type { Metadata, ResolvingMetadata } from 'next'

import {
	CohortPageView,
	generateDynamicCohortMetadata,
} from '../../cohorts/[slug]/_components/cohort-page-view'

export const dynamic = 'force-dynamic'

export async function generateMetadata(
	props: {
		params: Promise<{ slug: string }>
		searchParams: Promise<{ [key: string]: string | string[] | undefined }>
	},
	parent: ResolvingMetadata,
): Promise<Metadata> {
	return generateDynamicCohortMetadata(props, parent)
}

export default async function CohortLivePage(props: {
	params: Promise<{ slug: string }>
	searchParams: Promise<ParsedUrlQuery>
}) {
	return CohortPageView(props)
}
