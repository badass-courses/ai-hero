import { describe, expect, it, vi } from 'vitest'

import { withPurchaseOwnerChangeAnnouncement } from './purchase-owner-change-announcement'

function setup(overrides: { announce?: (id: string, via: string) => Promise<unknown> } = {}) {
	const order: string[] = []
	const adapter = {
		transferPurchaseToUser: vi.fn(async (_options: unknown) => {
			order.push('moved')
			return 'direct-result'
		}),
		transferPurchasesToNewUser: vi.fn(async (_options: unknown) => {
			order.push('moved')
		}),
		untouched: vi.fn(() => 'same'),
	}
	const announce = vi.fn(
		overrides.announce ??
			(async (id: string) => {
				order.push(`announced:${id}`)
			}),
	)
	const warn = vi.fn()
	const wrapped = withPurchaseOwnerChangeAnnouncement(adapter as never, {
		purchaseIdsForMerchantCustomer: async (customerId) => {
			order.push('read-ids')
			return customerId === 'mc-synthetic' ? ['p-1', 'p-2'] : []
		},
		announce,
		warn,
	}) as unknown as typeof adapter
	return { adapter, wrapped, announce, warn, order }
}

describe('adapter owner changes announce the purchase', () => {
	it('transferPurchaseToUser announces after the move commits', async () => {
		const { wrapped, announce, order } = setup()

		const result = await wrapped.transferPurchaseToUser({
			purchaseId: 'p-direct',
			sourceUserId: 'a',
			targetUserId: 'b',
		} as never)

		expect(result).toBe('direct-result')
		expect(announce).toHaveBeenCalledWith('p-direct', 'adapter.transferPurchaseToUser')
		expect(order).toEqual(['moved', 'announced:p-direct'])
	})

	it('transferPurchasesToNewUser reads the purchase ids before the move, then announces each', async () => {
		const { wrapped, announce, order } = setup()

		await wrapped.transferPurchasesToNewUser({
			merchantCustomerId: 'mc-synthetic',
			userId: 'u',
		} as never)

		expect(order).toEqual(['read-ids', 'moved', 'announced:p-1', 'announced:p-2'])
		expect(announce).toHaveBeenCalledWith('p-1', 'adapter.transferPurchasesToNewUser')
	})

	it('a failed announcement never fails the committed move', async () => {
		const { wrapped, warn } = setup({
			announce: async () => {
				throw new Error('inngest down')
			},
		})

		await expect(
			wrapped.transferPurchaseToUser({ purchaseId: 'p-direct' } as never),
		).resolves.toBe('direct-result')
		expect(warn).toHaveBeenCalledWith('purchase_owner_change.announce_failed', {
			purchaseId: 'p-direct',
			via: 'adapter.transferPurchaseToUser',
		})
	})

	it('leaves every other adapter method alone', () => {
		const { wrapped, adapter } = setup()
		expect(wrapped.untouched).toBe(adapter.untouched)
	})
})
