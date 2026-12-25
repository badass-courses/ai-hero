import { beforeEach, describe, expect, it, vi } from 'vitest'

import { redeem } from '@coursebuilder/commerce/redeem'

// The package's real claim. The adapter only records what it was asked.
const claim = vi.fn()
const viewer = vi.fn()
const ask = (email: string) =>
	redeem(
		{ body: { email, couponId: 'code-1', productIds: ['product-1'] } } as never,
		[],
		{
			adapter: { redeemFullPriceCoupon: claim },
			getCurrentUser: viewer,
			providers: [],
		} as never,
	)

describe('the address on a claim', () => {
	beforeEach(() => {
		claim
			.mockReset()
			.mockResolvedValue({ purchase: null, error: { message: 'refused' } })
		viewer.mockReset().mockResolvedValue(null)
	})

	it.each(['a..b.@example.test', 'first last@example.test', 'first@example'])(
		'may be %s when it is the signed-in account own',
		async (email) => {
			viewer.mockResolvedValue({ id: 'user-1', email })
			await ask(email)
			expect(claim).toHaveBeenCalledWith(
				expect.objectContaining({ email, currentUserId: 'user-1' }),
			)
		},
	)

	it.each([
		['signed out', null],
		[
			'signed in with another address',
			{ id: 'user-1', email: 'b@example.test' },
		],
		['signed in with no address', { id: 'user-1' }],
	])('is checked as before when %s', async (_name, user) => {
		viewer.mockResolvedValue(user)
		await expect(ask('a..b.@example.test')).rejects.toThrow(/email/i)
		expect(claim).not.toHaveBeenCalled()
		await ask('friend@example.test')
		expect(claim).toHaveBeenCalledOnce()
	})

	it('is checked when the session cannot be read', async () => {
		viewer.mockRejectedValue(new Error('no session'))
		await expect(ask('a..b.@example.test')).rejects.toThrow(/email/i)
		expect(claim).not.toHaveBeenCalled()
	})
})
