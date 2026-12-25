import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TeamSeatRedemptionDataSource } from '@/lib/team-seat-redemption'

const mocks = vi.hoisted(() => ({
	auth: vi.fn(),
	revalidate: vi.fn(),
	info: vi.fn(),
	error: vi.fn(),
	dataSource: { current: null as TeamSeatRedemptionDataSource | null },
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/server/logger', () => ({
	log: { info: mocks.info, error: mocks.error },
}))
// The real adapter, inngest and email wiring never load in this test.
vi.mock('@/lib/team-seat-redemption-drizzle', () => ({
	get drizzleTeamSeatRedemptionDataSource() {
		return mocks.dataSource.current
	},
}))
vi.mock('@/lib/team-manager-invitations-drizzle', () => ({}))

import { createFakeSeatDataSource } from '@/lib/team-seat-redemption.fixtures'

import { addTeamSeatsByEmailAction, inviteBillingAdminAction, removeBillingAdminAction, revokeBillingAdminInvitationAction } from './actions'

const idle = { status: 'idle' as const, message: '', results: [] }

function form(emails: string) {
	const formData = new FormData()
	formData.set('purchaseId', 'purchase-team')
	formData.set('emails', emails)
	return formData
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.auth.mockResolvedValue({ session: { user: { id: 'user-owner' } } })
})

it('blocks team invites and seat changes before auth on preview', async () => {
	vi.stubEnv('VERCEL_ENV', 'preview')
	try {
		for (const action of [inviteBillingAdminAction, addTeamSeatsByEmailAction, removeBillingAdminAction, revokeBillingAdminInvitationAction]) {
			expect((await action(idle, form('a@example.com'))).status).toBe('error')
		}
		expect(mocks.auth).not.toHaveBeenCalled()
		expect(mocks.revalidate).not.toHaveBeenCalled()
	} finally {
		vi.unstubAllEnvs()
	}
})

describe('addTeamSeatsByEmailAction', () => {
	afterEach(() => { vi.unstubAllEnvs() })
	it('refuses a signed-in non-manager server-side', async () => {
		const { dataSource } = createFakeSeatDataSource({
			seats: 5,
			roles: { 'user-learner': ['learner'] },
		})
		mocks.dataSource.current = dataSource
		mocks.auth.mockResolvedValue({ session: { user: { id: 'user-learner' } } })

		const state = await addTeamSeatsByEmailAction(idle, form('a@example.com'))

		expect(state).toEqual({
			status: 'error',
			message: 'You do not have permission to manage this team.',
			results: [],
			emails: 'a@example.com',
		})
		expect(dataSource.redeemFullPriceCoupon).not.toHaveBeenCalled()
		expect(mocks.revalidate).not.toHaveBeenCalled()
	})

	it('hands back a list that is too long', async () => {
		const { dataSource } = createFakeSeatDataSource({ seats: 60 })
		mocks.dataSource.current = dataSource
		const emails = Array.from(
			{ length: 51 },
			(_, i) => `seat-${i}@example.com`,
		).join('\n')

		expect(await addTeamSeatsByEmailAction(idle, form(emails))).toEqual({
			status: 'error',
			message: 'Add up to 50 addresses at a time.',
			results: [],
			emails,
		})
		expect(dataSource.redeemFullPriceCoupon).not.toHaveBeenCalled()
	})

	it('refuses an anonymous request', async () => {
		const { dataSource } = createFakeSeatDataSource({ seats: 5 })
		mocks.dataSource.current = dataSource
		mocks.auth.mockResolvedValue({ session: null })

		const state = await addTeamSeatsByEmailAction(idle, form('a@example.com'))

		expect(state.status).toBe('error')
		expect(dataSource.loadPurchase).not.toHaveBeenCalled()
	})

	it.each(['production', undefined])('adds until seats run out and logs counts on %s', async (deployment) => {
		vi.stubEnv('VERCEL_ENV', deployment ?? '')
		if (deployment === undefined) delete process.env.VERCEL_ENV
		const { dataSource } = createFakeSeatDataSource({ seats: 2 })
		mocks.dataSource.current = dataSource

		const state = await addTeamSeatsByEmailAction(
			idle,
			form('a@example.com b@example.com a@example.com c@example.com'),
		)

		expect(state.status).toBe('success')
		expect(state.message).toBe('Added 2 learners.')
		expect(state.results.map(({ status }) => status)).toEqual([
			'added-emailed',
			'added-emailed',
			'no-seats-left',
		])
		expect(mocks.revalidate).toHaveBeenCalledWith('/team')
		expect(mocks.info).toHaveBeenCalledWith('team.seats.added-by-email', {
			actorUserId: 'user-owner',
			purchaseId: 'purchase-team',
			addedCount: 2,
			emailFailedCount: 0,
			accessFailedCount: 0,
			alreadyHadAccessCount: 0,
			noSeatsLeftCount: 1,
			invalidCount: 0,
			failedCount: 0,
		})
		expect(JSON.stringify(mocks.info.mock.calls)).not.toContain('@')
	})

	it('counts emails and access that failed', async () => {
		mocks.dataSource.current = createFakeSeatDataSource({
			seats: 5,
			failLoginEmailFor: ['a@example.com'],
			failEventsFor: ['b@example.com', 'c@example.com'],
		}).dataSource

		await addTeamSeatsByEmailAction(
			idle,
			form('a@example.com b@example.com c@example.com d@example.com'),
		)

		expect(mocks.info).toHaveBeenCalledWith(
			'team.seats.added-by-email',
			expect.objectContaining({
				addedCount: 4,
				emailFailedCount: 1,
				accessFailedCount: 2,
			}),
		)
	})
})
