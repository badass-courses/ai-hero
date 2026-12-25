import { coupon, entitlements, purchases, users } from '@/db/schema'
import { EntitlementSourceType } from '@/lib/entitlement-source-type'
import { and, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm'

import type { PurchasePort } from '@coursebuilder/core/ports'

type Redeem = PurchasePort['redeemFullPriceCoupon']
type Refusal =
	| 'team-seat-redemption-already-claimed'
	| 'team-seat-access-not-ready'

/** What a refused person already has on this team's active code, if anything. */
async function heldSeat(
	db: Pick<typeof import('@/db').db, 'select'>,
	couponId: string,
	email: string,
): Promise<Refusal | null> {
	const [seat] = await db
		.select({ access: entitlements.id })
		.from(purchases)
		.innerJoin(users, eq(users.id, purchases.userId))
		.innerJoin(coupon, eq(coupon.id, purchases.redeemedBulkCouponId))
		.leftJoin(
			entitlements,
			and(
				eq(entitlements.sourceType, EntitlementSourceType.PURCHASE),
				eq(entitlements.sourceId, purchases.id),
				isNull(entitlements.deletedAt),
				or(
					isNull(entitlements.expiresAt),
					gt(entitlements.expiresAt, new Date()),
				),
			),
		)
		.where(
			and(
				eq(purchases.redeemedBulkCouponId, couponId),
				inArray(purchases.status, ['Valid', 'Restricted']),
				eq(coupon.status, 1),
				// As Course Builder writes a learner's address.
				eq(users.email, email.trim().toLowerCase().replace(/\s+/g, '+')),
			),
		)
		.orderBy(desc(entitlements.id))
		.limit(1)
	if (!seat) return null
	return seat.access
		? 'team-seat-redemption-already-claimed'
		: 'team-seat-access-not-ready'
}

/**
 * Course Builder answers someone who claims twice as if they have access, and on
 * a full code as if the code were unknown. Say what they really have instead.
 */
export const answerHeldTeamSeat =
	(db: Parameters<typeof heldSeat>[0], redeem: Redeem): Redeem =>
	async (input) => {
		const result = await redeem(input)
		if (result?.purchase || !input.couponId) return result
		const message = await heldSeat(db, input.couponId, input.email)
		if (!message) return result
		return {
			redeemingForCurrentUser: false,
			...result,
			purchase: null,
			error: { message },
		}
	}
