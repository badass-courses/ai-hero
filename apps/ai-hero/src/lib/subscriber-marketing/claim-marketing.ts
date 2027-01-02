import { db } from '@/db'
import { coupon, purchases } from '@/db/schema'
import { env } from '@/env.mjs'
import { isProductionDeployment } from '@/lib/preview-deployment.mjs'
import { log } from '@/server/logger'
import { and, asc, eq, gt, gte, isNotNull, lte, or, sql } from 'drizzle-orm'

function restrictedPrefixes() {
	const configured: string | undefined = env.MARKETING_RESTRICTED_BATCH_PREFIXES
	return (configured ?? '')
		.split(',')
		.map((prefix) => prefix.trim())
		.filter(Boolean)
}

function restricted(batch: unknown, prefixes: string[]) {
	return (
		typeof batch === 'string' &&
		prefixes.some((prefix) => batch.startsWith(prefix))
	)
}

async function reportMissingCoupon(purchaseId: string) {
	try {
		await log.warn('marketing.claim_coupon_missing', { purchaseId })
	} catch {
		// Logging must not interrupt the purchase record or the next claim.
	}
}

export async function classifyClaim(purchaseId: string, couponId: string) {
	const prefixes = restrictedPrefixes()
	if (!prefixes.length) {
		if (isProductionDeployment()) {
			void log
				.error('marketing.restricted_batches_unconfigured', { purchaseId })
				.catch(() => undefined)
		}
		return 'ordinary'
	}
	const [row] = await db
		.select({ fields: coupon.fields })
		.from(coupon)
		.where(eq(coupon.id, couponId))
		.limit(1)
	if (!row) {
		await reportMissingCoupon(purchaseId)
		return 'unknown'
	}
	return restricted(row.fields?.batch, prefixes) ? 'restricted' : 'ordinary'
}

export async function classifyPurchase(purchaseId: string) {
	const [row] = await db
		.select({
			couponId: purchases.couponId,
			redeemed: purchases.redeemedBulkCouponId,
		})
		.from(purchases)
		.where(eq(purchases.id, purchaseId))
		.limit(1)
	if (!row) throw new Error('Claim purchase unavailable')
	const id = row.couponId ?? row.redeemed
	return id ? classifyClaim(purchaseId, id) : 'ordinary'
}

/** Keyset pages, with the same case-sensitive prefix test as the event path. */
export async function recentRestrictedClaims(
	now: number,
	after: string | null,
): Promise<{ ids: string[]; next: string | null }> {
	const prefixes = restrictedPrefixes()
	if (!prefixes.length) {
		await log.error('marketing.restricted_batches_unconfigured', {})
		return { ids: [], next: null }
	}
	const rows = await db
		.select({ id: purchases.id, couponId: coupon.id, fields: coupon.fields })
		.from(purchases)
		.leftJoin(
			coupon,
			eq(
				coupon.id,
				sql`coalesce(${purchases.couponId}, ${purchases.redeemedBulkCouponId})`,
			),
		)
		.where(
			and(
				gte(purchases.createdAt, new Date(now - 30 * 86_400_000)),
				lte(purchases.createdAt, new Date(now)),
				or(
					isNotNull(purchases.couponId),
					isNotNull(purchases.redeemedBulkCouponId),
				),
				after ? gt(purchases.id, after) : undefined,
			),
		)
		.orderBy(asc(purchases.id))
		.limit(250)
	const ids: string[] = []
	for (const row of rows) {
		if (!row.couponId) await reportMissingCoupon(row.id)
		else if (restricted(row.fields?.batch, prefixes)) ids.push(row.id)
	}
	return { ids, next: rows.length === 250 ? rows[249]!.id : null }
}
