import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	find: vi.fn(),
	set: vi.fn(),
	where: vi.fn(),
	findOwner: vi.fn(),
	debug: vi.fn(),
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			deviceVerifications: { findMany: mocks.find },
			users: { findFirst: mocks.findOwner },
		},
		update: () => ({
			set: (values: unknown) => {
				mocks.set(values)
				return { where: mocks.where }
			},
		}),
	},
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/server/logger', () => ({
	log: { debug: mocks.debug, info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
import { mintDeviceCode, mintDeviceConsent } from '@/server/device-token-grant'
import { deviceVerifications } from '@/db/schema'
import { eq } from 'drizzle-orm'
import { deviceVerificationRouter } from './device-verification'
let deviceCode: string
const live = () => ({
	deviceCode,
	expires: new Date(Date.now() + 60_000),
	verifiedAt: null,
})
const verify = (
	consent = mintDeviceConsent('7BQA-9F3M', deviceCode, 'u1') ?? 'invalid',
	userCode = '7BQA-9F3M',
) =>
	deviceVerificationRouter
		.createCaller({ headers: new Headers() } as any)
		.verify({ userCode, consent })
beforeEach(() => {
	vi.clearAllMocks()
	mocks.findOwner.mockResolvedValue(owner())
	mocks.where.mockResolvedValue({ rowsAffected: 1 })
	deviceCode = mintDeviceCode({ clientName: 'aihero-cli', scope: 'admin:all' })!
	mocks.session.mockResolvedValue({
		session: { user: { id: 'u1' } },
		ability: { can: () => true },
	})
	mocks.find.mockImplementation(async () => [live()])
})
function owner(deletedAt: Date | null = null) {
	return {
		id: 'u1',
		name: 'Synthetic admin',
		email: 'admin@example.test',
		role: 'admin',
		roles: [
			{ active: true, deletedAt: null, role: { name: 'admin', active: true, deletedAt } },
		],
	}
}

describe('device scope approval', () => {
	it('requires the current approving admin role, not a stale session role', async () => {
		mocks.findOwner.mockResolvedValue(owner(new Date('2025-06-01T00:00:00Z')))
		expect(await verify()).toEqual({ status: 'scope-denied' })
		expect(mocks.set).not.toHaveBeenCalled()
	})
	it('records the approving admin only after explicit matching consent', async () => {
		expect(await verify()).toEqual({ status: 'device-verified' })
		expect(mocks.set).toHaveBeenCalledWith({
			verifiedAt: expect.any(Date),
			verifiedByUserId: 'u1',
		})
	})
	it('refuses a code that differs from what the approval page showed', async () => {
		const other = mintDeviceCode({
			clientName: 'learner-device',
			scope: 'learner:read',
		})!
		expect(await verify(mintDeviceConsent('7BQA-9F3M', other, 'u1')!)).toEqual({
			status: 'scope-denied',
		})
		expect(mocks.set).not.toHaveBeenCalled()
	})
	it('reports an approval race lost to another approver', async () => {
		mocks.where.mockResolvedValueOnce({ rowsAffected: 0 })
		expect(await verify()).toEqual({ status: 'already-verified' })
	})
	it('refuses a consent ticket issued to a different signed-in user', async () => {
		expect(
			await verify(mintDeviceConsent('7BQA-9F3M', deviceCode, 'other-user')!),
		).toEqual({ status: 'scope-denied' })
		expect(mocks.set).not.toHaveBeenCalled()
	})
	it('refuses an old unbound device code', async () => {
		deviceCode = 'legacy-uuid'
		expect(await verify()).toEqual({ status: 'scope-denied' })
		expect(mocks.set).not.toHaveBeenCalled()
	})
	it('allows a learner to approve only learner-read', async () => {
		deviceCode = mintDeviceCode({
			clientName: 'learner-device',
			scope: 'learner:read',
		})!
		mocks.session.mockResolvedValue({
			session: { user: { id: 'u1' } },
			ability: { can: () => false },
		})
		expect(await verify()).toEqual({ status: 'device-verified' })
		expect(mocks.findOwner).not.toHaveBeenCalled()
	})
	it.each(['7bqa-9f3m', '7BQA9F3M', ' 7bqa 9f3m '])(
		'accepts %j against consent for the stored form',
		async (typed) => {
			expect(await verify(undefined, typed)).toEqual({
				status: 'device-verified',
			})
			expect(mocks.find).toHaveBeenCalledWith(
				expect.objectContaining({
					where: eq(deviceVerifications.userCode, '7BQA-9F3M'),
				}),
			)
		},
	)
	it('gives a malformed code the unknown-code answer without a lookup', async () => {
		expect(await verify(undefined, 'fat-firefox-64')).toEqual({
			status: 'no-verification-found',
		})
		expect(mocks.find).not.toHaveBeenCalled()
	})
	it('gives an unknown code the same answer', async () => {
		mocks.find.mockResolvedValue([])
		expect(await verify()).toEqual({ status: 'no-verification-found' })
	})
	it('refuses a code shared by two live requests, even with consent for one', async () => {
		mocks.find.mockResolvedValue([live(), { ...live(), deviceCode: 'other' }])
		expect(await verify()).toEqual({ status: 'no-verification-found' })
		expect(mocks.set).not.toHaveBeenCalled()
	})
	it('approves the live request when an expired one has the same code', async () => {
		mocks.find.mockResolvedValue([
			live(),
			{ ...live(), deviceCode: 'old', expires: new Date(Date.now() - 1) },
		])
		expect(await verify()).toEqual({ status: 'device-verified' })
	})
	it('still says when the only match has expired', async () => {
		mocks.find.mockResolvedValue([
			{ ...live(), expires: new Date(Date.now() - 1) },
		])
		expect(await verify()).toEqual({ status: 'code-expired' })
		expect(mocks.set).not.toHaveBeenCalled()
	})
	it('keeps the code out of the logs', async () => {
		await verify()
		expect(mocks.debug).toHaveBeenCalledTimes(2)
		expect(JSON.stringify(mocks.debug.mock.calls)).not.toMatch(/7bqa/i)
	})
})
