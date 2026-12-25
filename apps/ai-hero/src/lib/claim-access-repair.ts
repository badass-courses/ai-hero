import type { DbExecutor } from '@/db/client'
import {
	entitlements,
	entitlementTypes,
	products,
	purchases,
	purchaseUserTransfer,
	users,
} from '@/db/schema'
import {
	and,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	notExists,
	notInArray,
	or,
	sql,
} from 'drizzle-orm'

import { EntitlementSourceType } from './entitlement-source-type'

const HOUR = 60 * 60 * 1000

/** Access normally lands within a minute, so an hour is not a slow queue. */
export const REPAIR_MIN_AGE_MS = HOUR
export const REPAIR_LOOK_BACK_MS = 4 * 24 * HOUR
/**
 * More than this many is a fault to fix, not places to repair, so nothing is
 * sent. It is also the most one run can send.
 */
export const REPAIR_MAX_CLAIMS = 5
export const REPAIR_MAX_SENDS = 2
/**
 * Inngest drops a repeat of the same purchase for 24 hours, even when the first
 * run failed. The second send waits that out.
 */
export const REPAIR_RESEND_AFTER_MS = 25 * HOUR

export const CLAIM_ACCESS_REPAIR_SEND_ENV = 'AIH_CLAIM_ACCESS_REPAIR_SEND'

/** Off, the job only logs what it would send. */
export function claimAccessRepairSends(
	source: Record<string, string | undefined> = process.env,
) {
	return source[CLAIM_ACCESS_REPAIR_SEND_ENV]?.trim() === 'true'
}

const CONTENT_ACCESS = ['cohort_content_access', 'workshop_content_access']
/** A transfer in any other state owns the place and its access. */
const NO_TRANSFER = ['AVAILABLE', 'CANCELED', 'EXPIRED'] as const

export type ClaimWithoutAccess = {
	purchaseId: string
	userId: string
	productId: string
	productType: 'cohort' | 'self-paced'
	redeemedBulkCouponId: string | null
	claimedAt: string
	sends: number
	lastSentAt: string | null
}

/**
 * Free places (a code or a team seat) that never got their course access.
 *
 * Any access row from the purchase counts, removed or expired ones too: someone
 * took that access away, and this must not hand it back. The same goes for a seat
 * whose team purchase no longer holds, and for a person blocked from buying.
 */
export async function findClaimsWithoutAccess(
	db: Pick<DbExecutor, 'select'>,
	now: Date,
	purchaseId?: string,
): Promise<ClaimWithoutAccess[]> {
	const rows = await db
		.select({
			purchaseId: purchases.id,
			userId: purchases.userId,
			productId: purchases.productId,
			productType: products.type,
			redeemedBulkCouponId: purchases.redeemedBulkCouponId,
			claimedAt: purchases.createdAt,
			fields: purchases.fields,
		})
		.from(purchases)
		.innerJoin(products, eq(products.id, purchases.productId))
		.where(
			and(
				purchaseId ? eq(purchases.id, purchaseId) : undefined,
				eq(purchases.status, 'Valid'),
				eq(purchases.totalAmount, '0'),
				isNotNull(purchases.userId),
				// A team purchase gives its buyer seats to hand out, not access.
				isNull(purchases.bulkCouponId),
				or(
					isNotNull(purchases.couponId),
					isNotNull(purchases.redeemedBulkCouponId),
				),
				inArray(products.type, ['cohort', 'self-paced']),
				lt(purchases.createdAt, new Date(now.getTime() - REPAIR_MIN_AGE_MS)),
				gt(purchases.createdAt, new Date(now.getTime() - REPAIR_LOOK_BACK_MS)),
				notExists(
					db
						.select({ id: users.id })
						.from(users)
						.where(
							and(
								eq(users.id, purchases.userId),
								sql`JSON_TYPE(JSON_EXTRACT(${users.fields}, '$.purchaseBlock')) = 'OBJECT'`,
							),
						),
				),
				notExists(
					db
						.select({ id: entitlements.id })
						.from(entitlements)
						.innerJoin(
							entitlementTypes,
							eq(entitlementTypes.id, entitlements.entitlementType),
						)
						.where(
							and(
								eq(entitlements.sourceType, EntitlementSourceType.PURCHASE),
								eq(entitlements.sourceId, purchases.id),
								inArray(entitlementTypes.name, CONTENT_ACCESS),
							),
						),
				),
				notExists(
					db
						.select({ id: purchaseUserTransfer.id })
						.from(purchaseUserTransfer)
						.where(
							and(
								eq(purchaseUserTransfer.purchaseId, purchases.id),
								notInArray(purchaseUserTransfer.transferState, [
									...NO_TRANSFER,
								]),
							),
						),
				),
			),
		)
		.orderBy(purchases.createdAt)
		.limit(100)
	const ended = await endedTeams(
		db,
		rows.flatMap((row) => row.redeemedBulkCouponId ?? []),
	)
	return rows
		.filter((row) => !ended.has(row.redeemedBulkCouponId))
		.map(({ fields, claimedAt, ...row }) => ({
			...row,
			userId: row.userId!,
			productType: row.productType as ClaimWithoutAccess['productType'],
			claimedAt: claimedAt.toISOString(),
			sends: Number(fields?.claimAccessRepair?.sends ?? 0),
			lastSentAt: fields?.claimAccessRepair?.lastSentAt ?? null,
		}))
}

/**
 * Codes with a team purchase, none of which still holds. A free code with
 * several uses has no team purchase, so it is never one of these.
 *
 * Its own read: no index covers `bulkCouponId`, so inside the query above it
 * would scan every purchase again for each recent seat.
 */
async function endedTeams(
	db: Pick<DbExecutor, 'select'>,
	couponIds: string[],
): Promise<Set<string | null>> {
	if (!couponIds.length) return new Set()
	const teams = await db
		.select({ couponId: purchases.bulkCouponId, status: purchases.status })
		.from(purchases)
		.where(inArray(purchases.bulkCouponId, couponIds))
	const ended = new Set(teams.map((team) => team.couponId))
	for (const { couponId, status } of teams)
		if (['Valid', 'Restricted'].includes(status)) ended.delete(couponId)
	return ended
}

/** Sort what was found into sends due now and places two sends did not fix. */
export function planClaimAccessRepair(claims: ClaimWithoutAccess[], now: Date) {
	const waited = (claim: ClaimWithoutAccess, ms: number) =>
		!claim.lastSentAt || now.getTime() - Date.parse(claim.lastSentAt) >= ms
	return {
		tooMany: claims.length > REPAIR_MAX_CLAIMS,
		due: claims.filter(
			(claim) =>
				claim.sends < REPAIR_MAX_SENDS && waited(claim, REPAIR_RESEND_AFTER_MS),
		),
		stuck: claims.filter(
			(claim) => claim.sends >= REPAIR_MAX_SENDS && waited(claim, HOUR),
		),
	}
}
