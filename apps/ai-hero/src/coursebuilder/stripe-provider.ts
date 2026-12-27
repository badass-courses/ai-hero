import { env } from '@/env.mjs'
import { PRICE_WENT_UP, stopIfPriceWentUp } from '@/lib/checkout-quoted-total'
import { requireLiveEffect } from '@/lib/preview-effects'
import { CHECKOUT_UNAVAILABLE_PATH } from '@/lib/purchase-guardrails'
import { scheduleCheckoutProductEvents } from '@/lib/subscriber-marketing/product-events-live'

import StripeProvider, {
	StripePaymentAdapter,
} from '@coursebuilder/commerce/stripe-provider'
import { logger } from '@coursebuilder/utils/logger'

// Course Builder logs whatever stops a checkout as an error. A higher price is
// none: the buyer is told, and `stopIfPriceWentUp` logs it under its own name.
const { error: logError } = logger
logger.error = (error, attrs) => {
	if (error.message !== PRICE_WENT_UP) logError(error, attrs)
}

const isRefusedEmail = (error: unknown) =>
	typeof error === 'object' &&
	error !== null &&
	'code' in error &&
	error.code === 'email_invalid'

class GiftPaymentAdapter extends StripePaymentAdapter {
	/**
	 * Some old accounts have an address Stripe refuses. Without one, Checkout
	 * asks the buyer for it, and the purchase still goes to the account that
	 * started the checkout.
	 */
	async createCustomer(...[params, options]: Parameters<StripePaymentAdapter['createCustomer']>) {
		try {
			return await super.createCustomer(params, options)
		} catch (error) {
			if (!params.email || !isRefusedEmail(error)) throw error
			const { email: _refused, ...withoutEmail } = params
			return await super.createCustomer(
				withoutEmail,
				// Stripe refuses a key it has seen with other details.
				options?.idempotencyKey
					? { ...options, idempotencyKey: `${options.idempotencyKey}:no-email` }
					: options,
			)
		}
	}

	async createCheckoutSession(...[params, options]: Parameters<StripePaymentAdapter['createCheckoutSession']>) {
		requireLiveEffect('checkout')
		stopIfPriceWentUp(params.metadata)
		const { createGiftCheckout } = await import('@/lib/c5-pricing/gift-checkout')
		const session = await createGiftCheckout({
			params,
			idempotencyKey: options?.idempotencyKey,
			create: (input, key) => super.createCheckoutSession(input, { ...options, idempotencyKey: key }),
			deps: {
				fact: async () => (await import('@/lib/c5-pricing/gift-server')).signedGiftFact(),
				claim: async (input) => {
					const { acquireDatabaseConnection } = await import('@/db')
					const { claimGiftSlot } = await import('@/lib/c5-pricing/gift-slots')
					const connection = await acquireDatabaseConnection()
					try { return await claimGiftSlot({ ...input, productId: String(params.metadata?.productId), connection, now: new Date() }) }
					finally { connection.release() }
				},
				bind: async (claim, sessionId) => {
					const { acquireDatabaseConnection } = await import('@/db')
					const { bindGiftSlot } = await import('@/lib/c5-pricing/gift-slots')
					const connection = await acquireDatabaseConnection()
					try { await bindGiftSlot(connection, claim, sessionId) }
					finally { connection.release() }
				},
				flag: async (sessionId, reason) => {
					const { log } = await import('@/server/logger')
					await log.error('c5.gift.review_required', { sessionId, reason }).catch(() => undefined)
				},
			},
		})
		// Observe the successful receipt only; Stripe inputs and gift behavior stay unchanged.
		scheduleCheckoutProductEvents(session, Math.max(0, ...(params.line_items ?? []).map((item) => item.quantity ?? 0)))
		return session
	}
}

export const stripeProvider = StripeProvider({
	// Where a buyer lands when checkout could not start.
	errorRedirectUrl: `${env.COURSEBUILDER_URL}${CHECKOUT_UNAVAILABLE_PATH}`,
	baseSuccessUrl: `${env.COURSEBUILDER_URL}`,
	cancelUrl: `${env.COURSEBUILDER_URL}`,
	paymentsAdapter: new GiftPaymentAdapter({
		stripeToken: env.STRIPE_SECRET_TOKEN,
		stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET,
	}),
})
