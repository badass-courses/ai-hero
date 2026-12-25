import { expect, it, vi } from 'vitest'

// The early-bird price reads a coupon id from a cookie the visitor controls. A
// refused id must get the same answer as one that has never existed.

const mocks = vi.hoisted(() => ({
	refused: false,
	row: undefined as Record<string, unknown> | undefined,
	read: vi.fn(),
}))

vi.mock('@/lib/coupon-tries', () => ({
	couponTryRefused: async () => mocks.refused,
}))
vi.mock('next/headers', () => ({
	cookies: async () => ({ get: () => ({ value: 'coupon_known' }) }),
}))
vi.mock('@/db', () => ({
	acquireDatabaseConnection: async () => ({
		query: async () => {
			mocks.read()
			return [mocks.row ? [mocks.row] : []]
		},
		release: () => {},
	}),
}))

import { presentedEarlyBirdCode } from '@/lib/c5-pricing/early-bird-code-server'

it('answers a refused early-bird id like an unknown one, with no read', async () => {
	const unknown = await presentedEarlyBirdCode()
	mocks.row = { id: 'coupon_known', status: 1, maxUses: 1, usedCount: 0 }
	expect(await presentedEarlyBirdCode()).not.toEqual(unknown)
	expect(mocks.read).toHaveBeenCalledTimes(2)

	mocks.refused = true
	expect(await presentedEarlyBirdCode()).toEqual(unknown)
	expect(mocks.read).toHaveBeenCalledTimes(2)
})
