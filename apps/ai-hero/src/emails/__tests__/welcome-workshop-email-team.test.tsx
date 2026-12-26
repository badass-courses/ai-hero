import * as React from 'react'
import { render } from '@react-email/render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import WelcomeCohortEmailForTeam from '../welcome-cohort-email-team'
import WelcomeWorkshopEmailForTeam from '../welcome-workshop-email-team'
import WelcomeWorkshopEmailForTeamRedeemer from '../welcome-workshop-email-team-redeemer'

vi.mock('@/env.mjs', () => ({
	env: {
		COURSEBUILDER_URL: 'https://www.aihero.dev',
		NEXT_PUBLIC_SUPPORT_EMAIL: 'support@aihero.dev',
		NEXT_PUBLIC_SITE_TITLE: 'AI Hero',
	},
}))

describe('WelcomeWorkshopEmailForTeam', () => {
	it('gives a bulk buyer the invite link and the seat rule', async () => {
		const inviteUrl = 'https://www.aihero.dev?code=bulk-abc'
		const html = await render(
			<WelcomeWorkshopEmailForTeam
				workshopTitle="Team Workshop"
				url="#start"
				inviteUrl={inviteUrl}
				quantity={7}
			/>,
		)

		expect(html).toMatchSnapshot()
		expect(html).toContain(`href="${inviteUrl}"`)
		expect(html).toContain('Each seat is for one person')
		expect(html).toContain('https://www.aihero.dev/team')
	})

	describe('one seat', () => {
		beforeEach(() => {
			vi.stubEnv('NEXT_PUBLIC_SUPPORT_EMAIL', 'seats@example.test')
		})
		afterEach(() => {
			vi.unstubAllEnvs()
		})

		const inviteUrl = 'https://www.aihero.dev?code=one'
		const props = {
			url: 'https://www.aihero.dev/start',
			inviteUrl,
			quantity: 1,
		}
		const details = { title: 'Team Course', schedule: '', workshops: [] }
		const emails = [
			[
				'workshop',
				(more: object) => (
					<WelcomeWorkshopEmailForTeam
						workshopTitle="Course"
						{...props}
						{...more}
					/>
				),
			],
			[
				'cohort',
				(more: object) => (
					<WelcomeCohortEmailForTeam
						cohortTitle="Course"
						{...props}
						{...more}
					/>
				),
			],
			[
				'cohort with dates',
				(more: object) => (
					<WelcomeCohortEmailForTeam
						cohortTitle="Course"
						welcomeDetails={details as never}
						{...props}
						{...more}
					/>
				),
			],
		] as const

		it.each(emails)(
			'asks the buyer first, before the link for someone else (%s)',
			async (_, email) => {
				const html = await render(email({}))
				const mine = html.indexOf('Claim it for yourself')
				expect(mine).toBeGreaterThan(0)
				expect(html.indexOf('For someone else?')).toBeGreaterThan(mine)
				expect(html).toContain(`href="${inviteUrl}"`)
				// Nobody has the course until the seat is claimed.
				expect(html).not.toContain('Get Started')
			},
		)

		it.each(emails)(
			'does not offer it to a buyer who has a place (%s)',
			async (_, email) => {
				const html = await render(email({ buyerHasPlace: true }))
				expect(html).not.toContain('Claim it for yourself')
				expect(html).toContain('Send this link to the person it is for')
				expect(html).toContain(`href="${inviteUrl}"`)
			},
		)

		it.each(emails)('says who moves a claimed seat (%s)', async (_, email) => {
			for (const buyerHasPlace of [false, true]) {
				const html = await render(email({ buyerHasPlace }))
				const words = html
					.replace(/<!--.*?-->/g, '')
					.replace(/<[^>]+>/g, '')
					.replace(/&#x27;/g, "'")
				expect(words).toContain(
					"The seat is for one person. If it needs to move after it's claimed, write to seats@example.test. You can see whether it has been claimed at ",
				)
				expect(html).toContain('href="mailto:seats@example.test"')
			}
		})
	})

	it('gives the seat claimer no invite link', async () => {
		const html = await render(
			<WelcomeWorkshopEmailForTeamRedeemer
				workshopTitle="Team Workshop"
				url="#start"
			/>,
		)

		expect(html).not.toContain('?code=')
		expect(html).not.toContain('Share this link with your team')
	})
})
