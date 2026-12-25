import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ info: vi.fn() }))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: { createFunction: (_o: unknown, _t: unknown, run: unknown) => run },
}))
vi.mock('@/lib/checkout-organization.server', () => ({
	resolveCheckoutOrganization: vi.fn(),
}))
vi.mock('@/server/logger', () => ({ log: { info: vi.fn(), error: vi.fn() } }))
vi.mock(
	'@coursebuilder/core/schemas/stripe/checkout-session-completed',
	() => ({
		checkoutSessionCompletedEvent: { parse: (event: unknown) => event },
	}),
)
vi.mock('@coursebuilder/commerce/stripe-subscription-utils', () => ({
	parseSubscriptionInfoFromCheckoutSession: mocks.info,
}))
import { stripeSubscriptionCheckoutSessionComplete } from './event-subscription-checkout-session-completed'

const account = { id: 'user-1', email: 'first last@example.test' }
const typed = { id: 'user-2', email: 'typed@example.test' }
const db = {
	getMerchantAccount: vi.fn(async () => ({ id: 'merchant-1' })),
	getUserById: vi.fn(async (id: string) =>
		id === account.id ? account : null,
	),
	findOrCreateUser: vi.fn(async () => ({ user: typed, isNewUser: true })),
}

/** Runs the handler up to the step after the one that finds the user. */
async function owner(metadata: Record<string, string>) {
	mocks.info.mockResolvedValue({ email: typed.email, metadata })
	let found: any
	const step = {
		run: async (name: string, run: () => Promise<unknown>) => {
			if (name === 'load the organization') throw new Error('far enough')
			const result = await run()
			if (name === 'load the user') found = result
			return result
		},
	}
	await expect(
		(stripeSubscriptionCheckoutSessionComplete as any)({
			event: { data: { stripeEvent: { data: { object: { id: 'cs_1' } } } } },
			step,
			db,
			paymentProvider: {
				options: {
					paymentsAdapter: {
						getCheckoutSession: async () => ({ mode: 'subscription' }),
					},
				},
			},
		}),
	).rejects.toThrow('far enough')
	return found.user.id
}

beforeEach(() => {
	vi.clearAllMocks()
})

it('gives a subscription to the account that started the checkout', async () => {
	expect(await owner({ userId: account.id })).toBe(account.id)
	expect(db.findOrCreateUser).not.toHaveBeenCalled()
})

it.each([[{}], [{ userId: 'gone' }]])(
	'uses the address typed at Stripe when there is no such account: %j',
	async (metadata) => {
		expect(await owner(metadata as Record<string, string>)).toBe(typed.id)
		expect(db.findOrCreateUser).toHaveBeenCalledWith(typed.email)
	},
)
