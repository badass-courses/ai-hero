import 'server-only'

import { db } from '@/db'
import { purchases } from '@/db/schema'
import {
	requiresDuplicateActivePurchaseGuardrail,
	type OwnedPlace,
} from '@/lib/purchase-guardrails'
import { log } from '@/server/logger'
import { and, eq, inArray, isNull, ne } from 'drizzle-orm'

/**
 * A buyer's live purchases of a product. A failed read must not stop a sale, so
 * it counts as none and is logged.
 */
export async function loadOwnedPlaces(
	userId: string,
	productId: string,
): Promise<OwnedPlace[]> {
	try {
		const rows = await db.query.purchases.findMany({
			where: and(
				eq(purchases.userId, userId),
				eq(purchases.productId, productId),
				inArray(purchases.status, ['Valid', 'Restricted']),
			),
		})
		return rows.map((row) => ({
			id: row.id,
			status: row.status,
			bulk: Boolean(row.bulkCouponId),
		}))
	} catch (error) {
		await log
			.error('checkout.owned_places_unreadable', {
				userId,
				productId,
				error: error instanceof Error ? error.message : String(error),
			})
			.catch(() => undefined)
		return []
	}
}

/**
 * Logs a sale to somebody who already had the product, so we can offer the
 * money back. Checkout can't stop two of these: a signed-out buyer, and a
 * payment page that was already open. Never throws: the buyer's access comes
 * after this.
 */
export async function reportAlreadyOwnedSale(sale: Sale) {
	try {
		return await findAlreadyOwnedSale(sale)
	} catch (error) {
		await log
			.error('checkout.already_owned_check_failed', {
				purchaseId: sale.purchase.id,
				error: error instanceof Error ? error.message : String(error),
			})
			.catch(() => undefined)
		return { reported: false }
	}
}

type Sale = {
	purchase: {
		id: string
		userId?: string | null
		productId: string
		status: string
		totalAmount: string | number
		createdAt: Date | string
		bulkCouponId?: string | null
		upgradedFromId?: string | null
	}
	productType?: string | null
	checkoutSessionId?: string | null
}

async function findAlreadyOwnedSale({
	purchase,
	productType,
	checkoutSessionId,
}: Sale) {
	if (
		!purchase.userId ||
		purchase.bulkCouponId ||
		!(Number(purchase.totalAmount) > 0) ||
		!requiresDuplicateActivePurchaseGuardrail(productType)
	)
		return { reported: false }

	const others = await db
		.select({
			id: purchases.id,
			status: purchases.status,
			createdAt: purchases.createdAt,
		})
		.from(purchases)
		.where(
			and(
				eq(purchases.userId, purchase.userId),
				eq(purchases.productId, purchase.productId),
				inArray(purchases.status, ['Valid', 'Restricted']),
				isNull(purchases.bulkCouponId),
				ne(purchases.id, purchase.id),
			),
		)
	const boughtAt = new Date(purchase.createdAt).getTime()
	const earlier = others.filter(
		({ id, createdAt }) =>
			createdAt.getTime() < boughtAt ||
			(createdAt.getTime() === boughtAt && id < purchase.id),
	)
	// Full access bought by a regional owner is not a second place.
	const liftedRegionalLimit =
		purchase.status === 'Valid' &&
		earlier.every(({ status }) => status === 'Restricted') &&
		earlier.some(({ id }) => id === purchase.upgradedFromId)
	if (earlier.length === 0 || liftedRegionalLimit) return { reported: false }

	await log.error('checkout.already_owned', {
		purchaseId: purchase.id,
		earlierPurchaseIds: earlier.map(({ id }) => id),
		userId: purchase.userId,
		productId: purchase.productId,
		checkoutSessionId: checkoutSessionId ?? null,
	})
	return { reported: true }
}
