import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ find: vi.fn() }))
vi.mock('@/db', () => ({
	db: { query: { deviceVerifications: { findMany: mocks.find } } },
}))

import { deviceVerifications } from '@/db/schema'
import { desc, eq } from 'drizzle-orm'

import { findDeviceVerification } from './device-verification-lookup'

const row = (deviceCode: string, expiresInMs: number) => ({
	deviceCode,
	expires: new Date(Date.now() + expiresInMs),
})
beforeEach(() => {
	vi.clearAllMocks()
})

describe('device sign-in lookup', () => {
	it('reads the two latest-expiring rows for the code', async () => {
		mocks.find.mockResolvedValue([row('live', 60_000)])
		await expect(findDeviceVerification('7BQA-9F3M')).resolves.toMatchObject({
			deviceCode: 'live',
		})
		expect(mocks.find).toHaveBeenCalledWith({
			where: eq(deviceVerifications.userCode, '7BQA-9F3M'),
			orderBy: desc(deviceVerifications.expires),
			limit: 2,
		})
	})
	it('refuses a code shared by two live rows', async () => {
		mocks.find.mockResolvedValue([row('a', 60_000), row('b', 30_000)])
		await expect(findDeviceVerification('7BQA-9F3M')).resolves.toBeNull()
	})
	it('ignores an expired row beside a live one', async () => {
		mocks.find.mockResolvedValue([row('live', 60_000), row('old', -1)])
		await expect(findDeviceVerification('7BQA-9F3M')).resolves.toMatchObject({
			deviceCode: 'live',
		})
	})
	it('returns an expired row so the caller can say so', async () => {
		mocks.find.mockResolvedValue([row('old', -1), row('older', -2)])
		await expect(findDeviceVerification('7BQA-9F3M')).resolves.toMatchObject({
			deviceCode: 'old',
		})
	})
	it('answers null without a query when there is no code', async () => {
		await expect(findDeviceVerification(undefined)).resolves.toBeNull()
		expect(mocks.find).not.toHaveBeenCalled()
	})
})
