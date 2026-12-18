// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

import { TeamInquiryForm } from './team-inquiry-form'
import { sendTeamInquiry } from './team-inquiry-actions'
import { inquiry } from './inquiry-fixtures.test-support'

vi.mock('./team-inquiry-actions', () => ({
	sendTeamInquiry: vi.fn(async () => ({ success: true })),
}))

const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	vi.useFakeTimers()
	vi.clearAllMocks()
	document.body.append(container)
	root = createRoot(container)
})
afterEach(() => {
	act(() => root.unmount())
	container.remove()
	vi.useRealTimers()
	vi.unstubAllGlobals()
})
function fill(fields: Record<string, string>) {
	for (const [name, value] of Object.entries(fields)) {
		const field = container.querySelector<HTMLInputElement | HTMLSelectElement>(
			'#' + name,
		)!
		expect(field.closest('[hidden]')).toBeNull()
		act(() => {
			field.value = value
			field.dispatchEvent(new Event('change', { bubbles: true }))
		})
	}
}
function check(value: string) {
	act(() =>
		container
			.querySelector<HTMLInputElement>(`input[value="${value}"]`)!
			.click(),
	)
}
async function submit() {
	await act(async () => {
		container
			.querySelector('form')!
			.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
	})
}
async function send() {
	fill(inquiry.contact)
	vi.advanceTimersByTime(4000)
	await submit()
	expect(sendTeamInquiry).toHaveBeenCalledOnce()
	return vi.mocked(sendTeamInquiry).mock.calls[0]![0].payload
}

describe('inquiry steps', () => {
	it('preserves selected courses and handles fast submits and expiry without losing answers', async () => {
		act(() =>
			root.render(
				<TeamInquiryForm
					location="/for-your-team"
					defaultProducts={['software_factories']}
				/>,
			),
		)
		fill({ learnerSeats: '27' })
		check('ai_coding_crash_course')
		await submit()
		fill(inquiry.contact)
		await submit()
		expect(sendTeamInquiry).not.toHaveBeenCalled()
		vi.mocked(sendTeamInquiry).mockResolvedValueOnce({
			error: 'This form expired.',
		})
		vi.advanceTimersByTime(3600001)
		await submit()
		expect(container.querySelector('[role=alert]')?.textContent).toContain(
			'expired',
		)
		expect(container.querySelector<HTMLInputElement>('#email')?.value).toBe(
			inquiry.contact.email,
		)
		expect(vi.mocked(sendTeamInquiry).mock.calls[0]![0].payload).toMatchObject({
			learnerSeats: 27,
			products: ['ai_coding_crash_course', 'software_factories'],
		})
	})
	it('switches to a license and carries procurement answers across steps', async () => {
		act(() => root.render(<TeamInquiryForm location="/for-your-team" />))
		check('org_license')
		expect(container.querySelector('#learnerSeats')).toBeNull()
		fill({
			seatTier: '500_plus',
			estimatedSeats: '610',
			targetTimeline: 'exploring',
			reportingNeed: 'weekly_csv',
		})
		check('po')
		check('security_review')
		await submit()
		expect(await send()).toMatchObject({
			inquiryIntent: 'org_license',
			estimatedSeats: 610,
			procurementRequirements: ['po', 'security_review'],
		})
	})
	it('reveals a delivery country and an optional partner name only when relevant', async () => {
		act(() =>
			root.render(
				<TeamInquiryForm
					location="/training-partners"
					defaultIntent="partner_live_training"
				/>,
			),
		)
		expect(container.querySelector('#deliveryCountryIso')).toBeNull()
		fill({
			companyCountryIso: 'US',
			deliveryLocation: 'other_country',
			deliveryCountryIso: 'CH',
			learnerCountBand: '10-25',
			deliveryFormat: 'onsite',
			targetTimeline: 'later',
		})
		await submit()
		await submit()
		expect(container.querySelector('[role=alert]')?.textContent).toContain(
			'topic',
		)
		check('evals_and_specs')
		fill({ partnerPreference: 'other', partnerPreferenceName: 'Test Partner' })
		await submit()
		expect(await send()).toMatchObject({
			deliveryCountryIso: 'CH',
			partnerPreferenceName: 'Test Partner',
			topics: ['evals_and_specs'],
		})
	})
	it('collects in-person event details and sends only the budget band', async () => {
		act(() =>
			root.render(
				<TeamInquiryForm
					location="/for-your-team"
					defaultIntent="bespoke_matt_or_speaking"
				/>,
			),
		)
		expect(container.querySelector('#eventCountryIso')).toBeNull()
		fill({
			engagementKind: 'public_conference',
			format: 'in_person',
			eventCountryIso: 'CA',
		})
		await submit()
		fill({
			expectedAudienceSize: '800_plus',
			budgetBand: 'fee',
			fee: '46000',
			travelAndLodgingCovered: 'yes',
		})
		await submit()
		const payload = await send()
		expect(payload).toMatchObject({
			eventDate: 'flexible',
			budgetBand: '25k_to_50k',
			eventCountryIso: 'CA',
			travelAndLodgingCovered: 'yes',
		})
		expect(payload).not.toHaveProperty('fee')
	})
})
