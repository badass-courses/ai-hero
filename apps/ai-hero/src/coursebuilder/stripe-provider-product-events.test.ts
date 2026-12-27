import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	create: vi.fn(),
	customer: vi.fn(),
	schedule: vi.fn(),
	gift: vi.fn(),
	log: vi.fn(),
}))
vi.mock('@/server/logger', () => ({ log: { info: mocks.log } }))
vi.mock('@/env.mjs', () => ({
	env: {
		COURSEBUILDER_URL: 'https://example.test',
		STRIPE_SECRET_TOKEN: 'sk_test_fixture',
		STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
	},
}))
vi.mock('@/lib/subscriber-marketing/product-events-live', () => ({
	scheduleCheckoutProductEvents: mocks.schedule,
}))
vi.mock('@/lib/c5-pricing/gift-checkout', () => ({
	createGiftCheckout: mocks.gift,
}))
vi.mock('@coursebuilder/commerce/stripe-provider', () => ({
	default: (options: unknown) => ({ options }),
	StripePaymentAdapter: class {
		constructor(_config: unknown) {}
		createCheckoutSession(params: unknown, options: unknown) {
			return mocks.create(params, options)
		}
		createCustomer(params: unknown, options: unknown) {
			return mocks.customer(params, options)
		}
	},
}))
import { withQuotedTotal } from '@/lib/checkout-quoted-total'

import { logger } from '@coursebuilder/utils/logger'

import { stripeProvider } from './stripe-provider'

beforeEach(() => {
	vi.clearAllMocks()
})
it('observes the successful server receipt without changing Stripe inputs or return value', async () => {
	const params = {
		metadata: { userId: 'user-test' },
		line_items: [{ price: 'price_test', quantity: 4 }],
	}
	const options = { idempotencyKey: 'test-idempotency' }
	const session = { id: 'cs_test', metadata: { userId: 'user-test' } }
	mocks.create.mockResolvedValue(session)
	mocks.gift.mockImplementation(async ({ create, params, idempotencyKey }) =>
		create(params, idempotencyKey),
	)
	const adapter = stripeProvider.options.paymentsAdapter!
	expect(await adapter.createCheckoutSession(params, options)).toBe(session)
	expect(mocks.create).toHaveBeenCalledOnce()
	expect(mocks.create).toHaveBeenCalledWith(params, options)
	expect(mocks.schedule).toHaveBeenCalledWith(session, 4)
})
it('creates nothing at Stripe when the order costs more than the price clicked', async () => {
	const onHigher = vi.fn()
	const order = { metadata: { expectedTotalCents: '100000' } }
	const start = (quotedCents: number) =>
		withQuotedTotal(quotedCents, onHigher, () =>
			stripeProvider.options.paymentsAdapter!.createCheckoutSession(order),
		)
	await expect(start(25_000)).rejects.toThrow('price-went-up')
	expect(onHigher).toHaveBeenCalledWith(100_000)
	expect(mocks.gift).not.toHaveBeenCalled()
	expect(mocks.log.mock.calls).toEqual([
		['checkout.price_went_up', { shownCents: 25_000, totalCents: 100_000 }],
	])

	mocks.gift.mockResolvedValue({ id: 'cs_test' })
	await expect(start(100_000)).resolves.toEqual({ id: 'cs_test' })
	expect(onHigher).toHaveBeenCalledOnce()
	expect(mocks.log).toHaveBeenCalledOnce()
})
it('logs a higher price as no error, and every other one as before', () => {
	const shown = vi.spyOn(console, 'error').mockImplementation(() => {})
	const context = { context: 'stripe.checkout.session-create' }
	logger.error(new Error('price-went-up'), context)
	expect(shown).not.toHaveBeenCalled()
	logger.error(new Error('provider-total-mismatch'), context)
	expect(shown.mock.calls[0]).toEqual([
		expect.stringMatching(/provider-total-mismatch.*session-create/),
	])
	shown.mockRestore()
})
it('does not report a refused or failed checkout', async () => {
	mocks.gift.mockRejectedValueOnce(new Error('synthetic refusal'))
	await expect(
		stripeProvider.options.paymentsAdapter!.createCheckoutSession({}),
	).rejects.toThrow('synthetic refusal')
	expect(mocks.schedule).not.toHaveBeenCalled()
})

const refusal = (code: string) => Object.assign(new Error(code), { code })
const customer = {
	email: 'first last@example.test',
	metadata: { userId: 'user-test' },
}

it('creates the customer without an address Stripe refuses', async () => {
	mocks.customer
		.mockRejectedValueOnce(refusal('email_invalid'))
		.mockResolvedValueOnce('cus_test')
	await expect(
		stripeProvider.options.paymentsAdapter!.createCustomer(customer, {
			idempotencyKey: 'checkout-1:customer',
		}),
	).resolves.toBe('cus_test')
	expect(mocks.customer.mock.calls).toEqual([
		[customer, { idempotencyKey: 'checkout-1:customer' }],
		[
			{ metadata: { userId: 'user-test' } },
			{ idempotencyKey: 'checkout-1:customer:no-email' },
		],
	])
})

it('keeps the address when Stripe accepts it', async () => {
	mocks.customer.mockResolvedValueOnce('cus_test')
	await stripeProvider.options.paymentsAdapter!.createCustomer(customer)
	expect(mocks.customer).toHaveBeenCalledOnce()
})

it('does not retry another refusal', async () => {
	mocks.customer.mockRejectedValue(refusal('rate_limit'))
	await expect(
		stripeProvider.options.paymentsAdapter!.createCustomer(customer),
	).rejects.toThrow('rate_limit')
	expect(mocks.customer).toHaveBeenCalledOnce()
})

it('sends a buyer whose checkout failed to the page that says so', () => {
	expect(stripeProvider.options.errorRedirectUrl).toBe(
		'https://example.test/subscribe/error?reason=checkout-unavailable',
	)
})
