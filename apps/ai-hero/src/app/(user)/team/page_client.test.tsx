// @vitest-environment happy-dom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const add = vi.hoisted(() => vi.fn())
vi.mock('@/app/(user)/team/actions', () => ({
	addTeamSeatsByEmailAction: add,
	inviteBillingAdminAction: vi.fn(),
	removeBillingAdminAction: vi.fn(),
	revokeBillingAdminInvitationAction: vi.fn(),
}))
vi.mock('@/components/cld-image', () => ({ CldImage: () => null }))
vi.mock('@/components/team-progress/team-progress-section', () => ({
	TeamProgressSection: () => null,
}))
vi.mock('@coursebuilder/commerce-next/team/claimed-team-seats', () => ({
	ClaimedTeamSeats: () => null,
}))
vi.mock('@coursebuilder/commerce-next/team/invite-team', () => ({
	Root: () => null,
	InviteLink: () => null,
	CopyInviteLinkButton: () => null,
	SeatsAvailable: () => null,
}))

vi.mock('@/app/(commerce)/_components/claim-own-seat', () => ({
	ClaimOwnSeat: (props: object) => <p data-claim="">{JSON.stringify(props)}</p>,
}))

import { TeamPageTemplate } from './page_client'

let root: Root
/** The team page, as the server sends it with this many of two seats taken. */
const show = (usedCount: number, canTakeSeat = false) =>
	act(async () =>
		root.render(
			<TeamPageTemplate
				{...({
					view: 'manager',
					viewer: { email: 'manager@example.test' },
					organizations: [
						{
							id: 'org-1',
							name: 'Team',
							managers: [],
							pendingInvitations: [],
						},
					],
					bulkPurchases: [
						{
							state: 'active',
							canTakeSeat,
							purchase: {
								id: 'purchase-1',
								productId: 'course',
								organizationId: 'org-1',
							},
							bulkCoupon: { id: 'code', status: 1, maxUses: 2, usedCount },
						},
					],
				} as unknown as React.ComponentProps<typeof TeamPageTemplate>)}
			/>,
		),
	)
const box = () =>
	document.querySelector<HTMLTextAreaElement>('textarea[name=emails]')
const submit = (emails: string) =>
	act(async () => {
		box()!.value = emails
		box()!.form!.requestSubmit()
	})
const text = () => document.body.textContent

beforeEach(async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	root = createRoot(document.body.appendChild(document.createElement('div')))
	await show(0)
})
afterEach(async () => {
	await act(async () => root.unmount())
	document.body.innerHTML = ''
	add.mockReset()
	vi.unstubAllGlobals()
})

it('keeps what happened to each address after the last seat is filled', async () => {
	add.mockResolvedValue({
		status: 'success',
		message: 'Added 2 learners.',
		results: [
			{ email: 'one@example.test', status: 'added-emailed' },
			{ email: 'two@example.test', status: 'added-email-failed' },
		],
	})
	await submit('one@example.test\ntwo@example.test')
	await show(2)

	expect(box()).toBeNull()
	expect(text()).toContain('Added 2 learners.')
	expect(text()).toContain('one@example.test')
	expect(text()).toContain(
		"two@example.testAdded, but we couldn't confirm their login email was sent.",
	)
	expect(text()).not.toContain('Add learners')
})

it('shows no form or results for a team that was already full', async () => {
	await act(async () => root.render(null))
	await show(2)
	// Only the manager invite is left.
	expect(document.querySelectorAll('form')).toHaveLength(1)
	expect(text()).not.toMatch(/Add learners|Added/)
})

it('keeps the addresses in the box when nothing came of them', async () => {
	add.mockImplementation(async (_state, form: FormData) => ({
		status: 'error',
		message: 'Add up to 50 addresses at a time.',
		results: [],
		emails: form.get('emails'),
	}))
	await submit('one@example.test\ntwo@example.test')
	expect(text()).toContain('Add up to 50 addresses at a time.')
	expect(box()!.value).toBe('one@example.test\ntwo@example.test')
})

it('empties the box once the addresses are added', async () => {
	add.mockResolvedValue({
		status: 'success',
		message: 'Added 1 learner.',
		results: [{ email: 'one@example.test', status: 'added-emailed' }],
	})
	await submit('one@example.test')
	await show(1)
	expect(text()).toContain('one@example.test')
	expect(box()!.value).toBe('')
})

it.each([
	[0, 2],
	[1, 1],
])(
	'lets the buyer take a seat, when the server says they may (%i taken)',
	async (taken, seatsLeft) => {
		const claim = () => document.querySelector('[data-claim]')
		expect(claim()).toBeNull()
		await show(taken, true)
		expect(JSON.parse(claim()!.textContent!)).toEqual({
			email: 'manager@example.test',
			couponId: 'code',
			productId: 'course',
			seatsLeft,
			openWelcome: true,
		})
	},
)
