import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { expectedTeamAMembers } from '@/lib/analytics/learning-teams.fixtures'
import type { TeamProgressBlock } from '@/lib/team-progress'

import { TeamProgressSection } from './team-progress-section'

const members = expectedTeamAMembers.map(
	({ userId: _userId, ...member }) => member,
)

const managed: TeamProgressBlock = {
	teamId: 'bulk-coupon',
	scope: 'team',
	data: {
		asOf: '2026-10-29T12:00:00.000Z',
		pii: true,
		team: {
			teamId: 'bulk-coupon',
			product: { id: 'product', name: 'Synthetic Cohort' },
			seats: { bought: 5, redeemed: 3, unredeemed: 2 },
			organization: { id: 'org-a', name: 'Acme Robotics' },
		},
		members,
	},
}

const self: TeamProgressBlock = {
	teamId: 'bulk-coupon',
	scope: 'self',
	data: {
		...managed.data,
		team: {
			...managed.data.team,
			organization: null,
			seats: { bought: 0, redeemed: 0, unredeemed: 0 },
		},
		members: members.slice(0, 1),
	},
}

describe('/team progress section', () => {
	it('renders nothing without team progress', () => {
		expect(
			renderToStaticMarkup(<TeamProgressSection teamProgress={[]} />),
		).toBe('')
	})

	it('shows managers every member row and unredeemed seats as a count', () => {
		const html = renderToStaticMarkup(
			<TeamProgressSection teamProgress={[managed]} />,
		)
		expect(html).toContain('API and MCP access')
		expect(html).toContain('Download CSV')
		expect(html).toContain('Weekly Monday CSV email')
		expect(html).toContain(
			'Emails a CSV report to your account email every Monday morning.',
		)
		expect(html).toContain('href="/api/team-telemetry/bulk-coupon?format=csv"')
		expect(html).toContain('Learner progress')
		expect(html).toContain('Acme Robotics')
		expect(html).toContain('3 of 5 seats')
		expect(html).toContain('u-seat@example.test')
		expect(html).toContain('idle@example.test')
		expect(html).toContain('2 seats not redeemed yet.')
	})

	it('links only the managed card when the viewer has both scopes', () => {
		const html = renderToStaticMarkup(
			<TeamProgressSection
				teamProgress={[self, { ...managed, teamId: 'pool/one' }]}
			/>,
		)
		expect(html.match(/Download CSV/g)).toHaveLength(1)
		expect(html.match(/Weekly Monday CSV email/g)).toHaveLength(1)
		expect(html).toContain('href="/api/team-telemetry/pool%2Fone?format=csv"')
	})

	it("shows a seat holder only their own row, without the team's details", () => {
		const html = renderToStaticMarkup(
			<TeamProgressSection teamProgress={[self]} />,
		)
		expect(html).not.toContain('API and MCP access')
		expect(html).not.toContain('Download CSV')
		expect(html).not.toContain('Weekly Monday CSV email')
		expect(html).not.toContain('/api/team-telemetry')
		expect(html).toContain('Your progress')
		expect(html).toContain('Your seat')
		expect(html).toContain('u-seat@example.test')
		expect(html).not.toContain('idle@example.test')
		expect(html).not.toContain('Acme Robotics')
		expect(html).not.toContain('seats not redeemed')
		expect(html).not.toContain('seats redeemed')
	})
})
