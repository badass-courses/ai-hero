import { createHash } from 'node:crypto'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'

import type { db as database } from '../db/client'
import {
	coupon,
	entitlements,
	entitlementTypes,
	merchantCoupon,
	organization,
	organizationMemberships,
	purchases,
	users,
} from '../db/schema'
import { CRASH_COURSE_PPP_ALUMNI_MIGRATION as alumni } from './crash-course-ppp-alumni-backfill'
import { EntitlementSourceType } from './entitlement-source-type'

type Database = typeof database
const cohortCoupons = Object.entries(alumni.sourceProductCoupons)
const cohortIds = cohortCoupons.map(([id]) => id)
const couponIds: readonly string[] = Object.values(alumni.sourceProductCoupons)
const couponSource = EntitlementSourceType.COUPON
/** A seat on one of these products grants the credit. */
export const grantsCrashCourseAlumniCredit = (productId: string | null) =>
	productId !== null && cohortIds.includes(productId)
const list = (values: readonly string[]) =>
	sql.join(
		values.map((value) => sql`${value}`),
		sql`, `,
	)

export const isCrashCourseAlumniCoupon = (couponId: string) =>
	couponIds.includes(couponId)

export const isCrashCourseAlumniSeat = (purchase: {
	productId: string
	purchaseStatus: string
	redeemedBulkCouponId?: string | null
	bulkCouponId?: string | null
}) =>
	Boolean(purchase.redeemedBulkCouponId) &&
	!purchase.bulkCouponId &&
	cohortIds.includes(purchase.productId) &&
	['Valid', 'Restricted'].includes(purchase.purchaseStatus)

// One offer across C1–C4. Use the same primary key for paid, live seat, and
// backfill writes so racing events cannot mint a second copy of the discount.
export const crashCourseAlumniCreditId = (userId: string) =>
	`entitlement_cc_alumni_${createHash('sha256').update(userId).digest('hex')}`

export async function insertCrashCourseAlumniCreditOnce(
	db: Database,
	userId: string,
	entitlementType: string,
	insert: () => Promise<{ rowsAffected: number }>,
) {
	try {
		return (await insert()).rowsAffected === 1
	} catch (error) {
		// Check the actual key before treating a write error as a concurrent win.
		const cause = error instanceof Error ? (error.cause ?? error) : error
		if (
			!(
				cause &&
				typeof cause === 'object' &&
				'code' in cause &&
				cause.code === 'ER_DUP_ENTRY'
			)
		) {
			throw error
		}
		const existing = await db.query.entitlements.findFirst({
			where: and(
				eq(entitlements.id, crashCourseAlumniCreditId(userId)),
				eq(entitlements.userId, userId),
				eq(entitlements.sourceType, couponSource),
				eq(entitlements.entitlementType, entitlementType),
			),
			columns: { sourceId: true },
		})
		if (!existing || !isCrashCourseAlumniCoupon(existing.sourceId)) throw error
		return false
	}
}

const couponCatalog = sql`
	SELECT c.id AS couponId, JSON_UNQUOTE(JSON_EXTRACT(c.fields, '$.eligibilityCondition.productId')) AS productId
	FROM ${coupon} c JOIN ${merchantCoupon} m ON m.id = c.merchantCouponId
	WHERE c.id IN (${list(couponIds)}) AND c.status = 1 AND m.status = 1
		AND c.amountDiscount = ${alumni.creditAmountCents}
		AND m.amountDiscount = ${alumni.creditAmountCents} AND m.type = 'special credit'
		AND c.restrictedToProductId = ${alumni.targetProductId}
		AND c.maxUses = -1 AND (c.expires IS NULL OR c.expires > CURRENT_TIMESTAMP)
		AND JSON_UNQUOTE(JSON_EXTRACT(c.fields, '$.exclusive')) = 'true'
		AND JSON_UNQUOTE(JSON_EXTRACT(c.fields, '$.eligibilityCondition.type')) = 'hasValidProductPurchase'
`

export async function verifyCrashCourseAlumniCatalog(db: Database) {
	const { rows } = await db.execute(couponCatalog)
	return cohortCoupons.every(([productId, couponId]) =>
		rows.some(
			(row) => row.productId === productId && row.couponId === couponId,
		),
	)
}

const validPurchase = sql`('Valid', 'Restricted')`
type SeatScope =
	| { mode: 'backfill'; seat?: SeatKey }
	| { mode: 'live'; seat: SeatKey }
type SeatKey = { purchaseId: string; userId: string; productId: string }

function seatFacts(scope: SeatScope, entitlementType: string) {
	return sql`
		SELECT p.id AS purchaseId, p.userId, p.productId, c.couponId,
			COALESCE(personal.organizationId, seatMember.organizationId) AS organizationId,
			COALESCE(personal.id, seatMember.id) AS membershipId,
			EXISTS (SELECT 1 FROM ${purchases} paid WHERE paid.userId = p.userId
				AND paid.productId IN (${list(cohortIds)}) AND paid.status IN ${validPurchase}
				AND paid.redeemedBulkCouponId IS NULL AND paid.bulkCouponId IS NULL) AS cohortBuyer,
			EXISTS (SELECT 1 FROM ${purchases} owned WHERE owned.userId = p.userId
				AND owned.productId = ${alumni.targetProductId} AND owned.status IN ${validPurchase}) AS ownsCrashCourse,
			EXISTS (SELECT 1 FROM ${entitlements} e WHERE e.userId = p.userId
				AND e.entitlementType = ${entitlementType} AND (
					e.sourceType = ${couponSource} AND e.sourceId IN (${list(couponIds)})
					${scope.mode === 'backfill' ? sql`OR e.deletedAt IS NULL` : sql.empty()}
				)) AS alreadyCredited
		FROM ${purchases} p
		LEFT JOIN (${couponCatalog}) c ON c.productId = p.productId AND c.couponId = CASE p.productId
			${sql.join(
				cohortCoupons.map(
					([productId, couponId]) => sql`WHEN ${productId} THEN ${couponId}`,
				),
				sql` `,
			)} END
		LEFT JOIN ${users} u ON u.id = p.userId
		LEFT JOIN ${organization} o ON o.personalOrganizationUserId = u.id
		LEFT JOIN ${organizationMemberships} personal ON personal.personalOrganizationUserId = u.id
			AND personal.organizationId = o.id AND personal.userId = u.id
		LEFT JOIN ${organizationMemberships} seatMember ON personal.id IS NULL
			AND seatMember.organizationId = p.organizationId AND seatMember.userId = u.id
		WHERE p.productId IN (${list(cohortIds)}) AND p.status IN ${validPurchase}
			AND p.redeemedBulkCouponId IS NOT NULL AND p.bulkCouponId IS NULL
			${scope.seat ? sql`AND p.id = ${scope.seat.purchaseId} AND p.userId = ${scope.seat.userId} AND p.productId = ${scope.seat.productId}` : sql.empty()}
	`
}

export async function getCrashCourseAlumniEntitlementType(db: Database) {
	const row = await db.query.entitlementTypes.findFirst({
		where: eq(entitlementTypes.name, alumni.entitlementTypeName),
		columns: { id: true },
	})
	return row?.id ?? null
}

export async function grantCrashCourseSeatAlumniCredit(
	db: Database,
	scope: SeatScope & { seat: SeatKey },
	entitlementType: string,
) {
	const userId = scope.seat.userId
	return insertCrashCourseAlumniCreditOnce(db, userId, entitlementType, () =>
		db.execute(sql`
			INSERT INTO ${entitlements}
				(id, userId, organizationId, organizationMembershipId, entitlementType, sourceType, sourceId, metadata)
			SELECT ${crashCourseAlumniCreditId(userId)}, s.userId, s.organizationId, s.membershipId,
				${entitlementType}, ${couponSource}, s.couponId, JSON_OBJECT('eligibilityProductId', s.productId)
			FROM (${seatFacts(scope, entitlementType)}) s
			WHERE s.couponId IS NOT NULL AND s.membershipId IS NOT NULL
				AND NOT s.alreadyCredited AND NOT s.ownsCrashCourse
				${scope.mode === 'backfill' ? sql`AND NOT s.cohortBuyer` : sql.empty()}
			ORDER BY s.membershipId LIMIT 1
		`),
	)
}

/**
 * Ends the alumni credit once the refunded seat was the user's last cohort
 * purchase that would grant it. Call after the seat itself is Refunded.
 *
 * A credit's deletedAt is set both when it is spent and when it is revoked. The
 * database does not say which, so 'used' means likely: the user holds a Crash
 * Course purchase made before the credit was deleted.
 */
export async function endCrashCourseSeatAlumniCredit(
	db: Database,
	userId: string,
): Promise<{ status: 'none' | 'kept' | 'ended' | 'used'; creditId: string }> {
	const creditId = crashCourseAlumniCreditId(userId)
	const isCredit = and(
		eq(entitlements.id, creditId),
		eq(entitlements.userId, userId),
		eq(entitlements.sourceType, couponSource),
	)
	const [found] = await db.query.entitlements.findMany({
		where: isCredit,
		columns: { sourceId: true },
	})
	if (!found || !isCrashCourseAlumniCoupon(found.sourceId))
		return { status: 'none', creditId }

	const outcome = await db.transaction(async (tx) => {
		// Locks the user's cohort purchases and the gaps between them, so one that
		// is being bought now is either seen here or waits for this to commit.
		const cohorts = await tx
			.select()
			.from(purchases)
			.where(
				and(
					eq(purchases.userId, userId),
					inArray(purchases.status, ['Valid', 'Restricted']),
					inArray(purchases.productId, cohortIds),
				),
			)
			.for('update')
		// The grant's own rule: a team seat, or a purchase someone paid for.
		if (
			cohorts.some(
				(row) =>
					!row.bulkCouponId &&
					(row.redeemedBulkCouponId || Number(row.totalAmount) > 0),
			)
		)
			return { status: 'kept' as const }
		const [credit] = await tx
			.select()
			.from(entitlements)
			.where(isCredit)
			.for('update')
		if (!credit) return { status: 'none' as const }
		if (credit.deletedAt)
			return { status: 'deleted' as const, deletedAt: credit.deletedAt }
		await tx
			.update(entitlements)
			.set({ deletedAt: new Date() })
			.where(eq(entitlements.id, creditId))
		return { status: 'ended' as const }
	})
	if (outcome.status !== 'deleted') return { status: outcome.status, creditId }

	const crashCourses = await db.query.purchases.findMany({
		where: and(
			eq(purchases.userId, userId),
			eq(purchases.productId, alumni.targetProductId),
			inArray(purchases.status, ['Valid', 'Restricted']),
			isNull(purchases.redeemedBulkCouponId),
		),
		columns: { createdAt: true },
	})
	const used = crashCourses.some((row) => row.createdAt <= outcome.deletedAt)
	return { status: used ? 'used' : 'none', creditId }
}

const seatFact = z.object({
	purchaseId: z.string(),
	productId: z.string(),
	userId: z.string().nullable(),
	couponId: z.string().nullable(),
	membershipId: z.string().nullable(),
	cohortBuyer: z.union([z.literal(0), z.literal(1)]),
	ownsCrashCourse: z.union([z.literal(0), z.literal(1)]),
	alreadyCredited: z.union([z.literal(0), z.literal(1)]),
})

export async function planCrashCourseSeatAlumniBackfill(
	db: Database,
	entitlementType: string,
) {
	const { rows } = await db.execute(sql`
		SELECT * FROM (${seatFacts({ mode: 'backfill' }, entitlementType)}) s
		ORDER BY s.userId, s.productId, s.purchaseId
	`)
	const seats = z.array(seatFact).parse(rows)
	const counts = {
		eligible: 0,
		alreadyCredited: 0,
		skipped: {
			cohortBuyer: 0,
			ownsCrashCourse: 0,
			missingMembership: 0,
			missingUser: 0,
		},
	}
	const candidates = new Map<string, SeatKey>()
	const skippedUsers = new Set<string>()
	for (const seat of seats) {
		if (!seat.userId) {
			counts.skipped.missingUser++
			continue
		}
		if (skippedUsers.has(seat.userId) || candidates.has(seat.userId)) continue
		if (seat.cohortBuyer) counts.skipped.cohortBuyer++
		else if (seat.alreadyCredited) counts.alreadyCredited++
		else if (seat.ownsCrashCourse) counts.skipped.ownsCrashCourse++
		else {
			if (seat.membershipId && seat.couponId) {
				candidates.set(seat.userId, { ...seat, userId: seat.userId })
			}
			continue
		}
		skippedUsers.add(seat.userId)
	}
	counts.eligible = candidates.size
	counts.skipped.missingMembership = new Set(
		seats.flatMap(({ userId }) =>
			userId && !candidates.has(userId) && !skippedUsers.has(userId)
				? [userId]
				: [],
		),
	).size
	return { counts, candidates: [...candidates.values()] }
}
