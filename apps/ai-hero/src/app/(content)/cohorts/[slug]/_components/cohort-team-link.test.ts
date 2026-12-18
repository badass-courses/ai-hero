import { describe, expect, it } from 'vitest'

import { cohortTeamOptionsHref } from './cohort-team-href'

describe('cohortTeamOptionsHref', () => {
	it('links to the dedicated cohort team page when forTeamsBody exists', () => {
		expect(
			cohortTeamOptionsHref({
				id: 'cohort-xdy1m',
				fields: {
					slug: 'software-factories-for-real-engineers-xdy1m',
					forTeamsBody: '## Team story',
				},
			}),
		).toBe('/cohorts/software-factories-for-real-engineers-xdy1m/for-teams')
	})

	it('falls back to /for-your-team#software-factories when Software Factories lacks forTeamsBody', () => {
		expect(
			cohortTeamOptionsHref({
				id: 'cohort-xdy1m',
				fields: {
					slug: 'software-factories-for-real-engineers-xdy1m',
				},
			}),
		).toBe('/for-your-team#software-factories')
	})

	it('returns undefined for unrelated cohorts without forTeamsBody', () => {
		expect(
			cohortTeamOptionsHref({
				id: 'cohort-other',
				fields: {
					slug: 'other-cohort',
				},
			}),
		).toBeUndefined()
	})
})
