import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/components/layout-client', () => ({
	default: ({ children }: React.PropsWithChildren) => <>{children}</>,
}))
vi.mock('@/components/team-inquiry/team-inquiry-actions', () => ({
	sendTeamInquiry: vi.fn(),
}))

import { TeamInquiryForm } from '@/components/team-inquiry/team-inquiry-form'

import TrainingPartnersPage from './page'

describe('training partners lead form', () => {
	it('renders required routing fields and makes the form the main CTA', () => {
		const html = renderToStaticMarkup(<TrainingPartnersPage />)
		expect(html).toMatch(/<select[^>]*id="companyCountryIso"[^>]*required=""/)
		expect(html).toContain('What do you need?')
		expect(html.match(/type="radio"/g)).toHaveLength(2)
		expect(html).toContain('Live Partner Training')
		expect(html).toContain('Team Seats')
		expect(html).toContain('id="learnerCountBand"')
		expect(html).not.toContain('id="learnerSeats"')
		expect(html).not.toContain('id="teamSize"')
		expect(html).toContain('value="CH"')
		expect(html).toContain('value="GB"')
		expect(html.indexOf('<form')).toBeLessThan(html.indexOf('inovex logo'))
		for (const partner of ['inovex logo', 'This Dot Labs logo']) {
			expect(html).toContain(partner)
		}
		expect(html).toContain('Live, instructor-led AI Hero trainings in Europe.')
		expect(html).toContain(
			'Live, instructor-led AI Hero trainings outside Europe.',
		)
		// The form is the only path to a partner: no outbound links or contact
		// details on the page.
		for (const outbound of [
			'inovex.de',
			'thisdot.co',
			'Prefer to contact a partner directly?',
			'target="_blank"',
			'mailto:',
			'tel:',
		]) {
			expect(html).not.toContain(outbound)
		}
		const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1] ?? '')
		expect(hrefs.every((href) => href.startsWith('/'))).toBe(true)
		expect(hrefs).toContain('/for-your-team')
		for (const forbidden of [
			'Cohort',
			'C5',
			'Software Factories',
			'\u2014',
			'\u2013',
		]) {
			expect(html).not.toContain(forbidden)
		}
	})

	it('keeps the self-paced option on the same page without partner fields', () => {
		const html = renderToStaticMarkup(
			<TeamInquiryForm
				location="/training-partners"
				source="training-partners"
				allowedIntents={['partner_live_training', 'self_paced_seats']}
				defaultIntent="self_paced_seats"
			/>,
		)
		expect(html).toContain('id="learnerSeats"')
		expect(html).not.toContain('id="companyCountryIso"')
		expect(html).not.toMatch(/Cohort|C5|Software Factories|[\u2013\u2014]/)
	})
})
