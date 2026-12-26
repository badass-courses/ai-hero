import 'server-only'

import { stripeProvider } from '@/coursebuilder/stripe-provider'
import { db } from '@/db'
import { merchantCustomer, products, purchases } from '@/db/schema'
import { loadOwnedPlaces } from '@/lib/owned-places'
import {
	duplicatePurchaseGuard,
	requiresDuplicateActivePurchaseGuardrail,
} from '@/lib/purchase-guardrails'
import { log } from '@/server/logger'
import { eq } from 'drizzle-orm'
import type Stripe from 'stripe'

import type { StripePaymentAdapter } from '@coursebuilder/commerce/stripe-provider'

const checkouts = () =>
	(stripeProvider.options.paymentsAdapter as StripePaymentAdapter).stripe
		.checkout.sessions

/**
 * Closes the payment pages a buyer still has open for what they just bought, so
 * a forgotten tab can't charge them for it again.
 *
 * It closes only what checkout would refuse to open now, by the same rule. Team
 * orders, lifting a regional limit, and other products stay open. So does a
 * page opened signed out, because nothing says whose it is.
 *
 * Throws when a page couldn't be closed, so it can be tried again. Run it apart
 * from anything the buyer is waiting for.
 */
export async function closeOtherCheckouts(purchaseId: string) {
	const [sale] = await db
		.select({
			userId: purchases.userId,
			productId: purchases.productId,
			bulkCouponId: purchases.bulkCouponId,
			productType: products.type,
		})
		.from(purchases)
		.innerJoin(products, eq(products.id, purchases.productId))
		.where(eq(purchases.id, purchaseId))
	if (
		!sale?.userId ||
		sale.bulkCouponId ||
		!requiresDuplicateActivePurchaseGuardrail(sale.productType)
	)
		return { closed: [] }
	const { userId, productId, productType } = sale

	const open: Stripe.Checkout.Session[] = []
	for (const customer of await stripeCustomers(userId)) {
		open.push(
			...(await openPages(customer)).filter(
				({ mode, metadata }) =>
					mode === 'payment' &&
					metadata?.userId === userId &&
					metadata.productId === productId,
			),
		)
	}
	if (open.length === 0) return { closed: [] }

	const existing = await loadOwnedPlaces(userId, productId)
	const closed: string[] = []
	const failed: string[] = []
	for (const { id, metadata } of open) {
		const decision = duplicatePurchaseGuard({
			productType,
			quantity: 1,
			// If it doesn't say, it may be for a team.
			team: metadata?.bulk !== 'false',
			existing,
			regionalCouponApplied: Boolean(
				metadata?.appliedPPPStripeCouponId ||
				metadata?.accessRestriction === 'region',
			),
			upgradeFromPurchaseId:
				metadata?.upgradeFromPurchaseId ?? metadata?.upgradedFromPurchaseId,
		})
		if (decision !== 'already-own') continue
		try {
			await checkouts().expire(id, {}, { timeout: 5_000, maxNetworkRetries: 1 })
			closed.push(id)
		} catch {
			// Often one that was paid a moment ago, which the next try won't list.
			failed.push(id)
		}
	}
	if (closed.length > 0)
		await log.info('checkout.others_expired', {
			purchaseId,
			checkoutSessionIds: closed,
		})
	if (failed.length > 0)
		throw new Error(`could not close checkouts: ${failed.join(', ')}`)
	return { closed }
}

async function openPages(customer: string) {
	try {
		const { data } = await checkouts().list(
			{ customer, status: 'open', limit: 100 },
			{ timeout: 5_000, maxNetworkRetries: 1 },
		)
		return data
	} catch (error) {
		// A customer deleted at Stripe has no pages, and asking again won't help.
		if ((error as { code?: unknown } | null)?.code === 'resource_missing')
			return []
		throw error
	}
}

async function stripeCustomers(userId: string) {
	const rows = await db
		.select({ identifier: merchantCustomer.identifier })
		.from(merchantCustomer)
		.where(eq(merchantCustomer.userId, userId))
	return new Set(
		rows.map(({ identifier }) => identifier).filter((id) => /^cus_/.test(id)),
	)
}
