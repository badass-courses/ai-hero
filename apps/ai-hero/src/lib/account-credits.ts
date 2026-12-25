import { coupon, entitlements } from '@/db/schema'
import { EntitlementSourceType } from '@/lib/entitlement-source-type'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'

type Db = Pick<typeof import('@/db').db, 'select' | 'update'>

const heldCredits = (userId: string, entitlementTypeId: string) =>
	and(
		eq(entitlements.userId, userId),
		eq(entitlements.entitlementType, entitlementTypeId),
		eq(entitlements.sourceType, EntitlementSourceType.COUPON),
	)

/**
 * Mark the credits a paid checkout used as spent on that purchase. Safe to
 * repeat. `alreadyGone` lists those spent, or taken back, before this purchase
 * could use them: two open checkouts can both hold the same credit.
 */
export async function spendAccountCredits(
	db: Db,
	{
		purchase,
		entitlementTypeId,
		couponIds,
	}: {
		purchase: { id: string; userId: string; createdAt: Date | string }
		entitlementTypeId: string
		couponIds: string[]
	},
) {
	const used = and(
		heldCredits(purchase.userId, entitlementTypeId),
		inArray(entitlements.sourceId, couponIds),
	)
	const { rowsAffected } = await db
		.update(entitlements)
		.set({
			deletedAt: new Date(),
			metadata: sql`JSON_SET(COALESCE(${entitlements.metadata}, JSON_OBJECT()), '$.spentOnPurchaseId', ${purchase.id})`,
		})
		.where(and(used, isNull(entitlements.deletedAt)))
	const credits = await db
		.select({
			couponId: entitlements.sourceId,
			metadata: entitlements.metadata,
			deletedAt: entitlements.deletedAt,
		})
		.from(entitlements)
		.where(used)

	// A credit that doesn't name its purchase was spent before that was kept.
	const purchasedAt = new Date(purchase.createdAt)
	const gone = ({ metadata, deletedAt }: (typeof credits)[number]) =>
		metadata?.spentOnPurchaseId
			? metadata.spentOnPurchaseId !== purchase.id
			: Boolean(deletedAt && deletedAt < purchasedAt)
	const alreadyGone = couponIds.filter((id) => {
		const held = credits.filter(({ couponId }) => couponId === id)
		return held.length > 0 && held.every(gone)
	})
	return { marked: rowsAffected || 0, alreadyGone }
}

/**
 * Whether this person was ever given this credit, spent or not. Its coupon can
 * have been switched off and replaced since, so the coupon's id doesn't matter.
 */
export async function hasHadAccountCredit(
	db: Pick<Db, 'select'>,
	credit: {
		userId: string
		entitlementTypeId: string
		fromProductId: string
		forProductId: string
		amountInCents: number
	},
) {
	const [had] = await db
		.select({ id: entitlements.id })
		.from(entitlements)
		.innerJoin(coupon, eq(coupon.id, entitlements.sourceId))
		.where(
			and(
				heldCredits(credit.userId, credit.entitlementTypeId),
				sql`${entitlements.metadata}->>'$.eligibilityProductId' = ${credit.fromProductId}`,
				eq(coupon.amountDiscount, credit.amountInCents),
				// One without a product is good for this one too.
				or(
					isNull(coupon.restrictedToProductId),
					eq(coupon.restrictedToProductId, credit.forProductId),
				),
			),
		)
		.limit(1)
	return Boolean(had)
}
