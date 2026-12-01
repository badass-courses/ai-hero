import { db } from '@/db'
import { products, purchases } from '@/db/schema'
import { and, eq, inArray, sql } from 'drizzle-orm'

/** Active distinct cohort purchases a learner needs for the Legend role. */
export const LEGEND_COHORT_THRESHOLD = 3

const activeCohortPurchasesForUser = (userId: string) =>
	and(
		eq(purchases.userId, userId),
		inArray(purchases.status, ['Valid', 'Restricted']),
		eq(products.type, 'cohort'),
	)

const distinctCohortCount = sql<number>`count(distinct ${purchases.productId})`

export const countActiveDistinctCohortPurchasesForUser = async (
	userId: string,
) => {
	const [result] = await db
		.select({
			count: distinctCohortCount,
		})
		.from(purchases)
		.innerJoin(products, eq(products.id, purchases.productId))
		.where(activeCohortPurchasesForUser(userId))

	return Number(result?.count ?? 0)
}

/** Compare the current set with the same set plus the lost cohort product. */
export async function getLegendCohortCountsAfterPurchaseLoss({
	userId,
	productId,
}: {
	userId: string
	productId: string
}) {
	const [result] = await db
		.select({
			count: distinctCohortCount,
			productStillCounted: sql<number>`max(case when ${purchases.productId} = ${productId} then 1 else 0 end)`,
		})
		.from(purchases)
		.innerJoin(products, eq(products.id, purchases.productId))
		.where(activeCohortPurchasesForUser(userId))

	const after = Number(result?.count ?? 0)
	const before =
		after + (Number(result?.productStillCounted ?? 0) === 1 ? 0 : 1)
	return { before, after }
}

/** An unknown count (undefined) keeps the legend event, so the legend function decides. */
export const shouldSendLegendEvent = (activeCohortCount: number | undefined) =>
	activeCohortCount === undefined ||
	activeCohortCount >= LEGEND_COHORT_THRESHOLD
