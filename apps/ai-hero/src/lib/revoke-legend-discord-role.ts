import { db } from '@/db'
import { entitlements, entitlementTypes } from '@/db/schema'
import { DISCORD_LEGEND_ROLE_ID } from '@/lib/discord-legend'
import { removeDiscordRole } from '@/lib/discord-utils'
import {
	getLegendCohortCountsAfterPurchaseLoss,
	LEGEND_COHORT_THRESHOLD,
} from '@/lib/legend-cohort-count'
import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm'

/** Revoke only when losing this cohort product takes the holder below the threshold. */
export async function revokeLegendIfBelowThreshold({
	userId,
	productId,
}: {
	userId: string
	productId: string
}) {
	const cohortRoleType = await db.query.entitlementTypes.findFirst({
		where: eq(entitlementTypes.name, 'cohort_discord_role'),
	})
	if (!cohortRoleType) return null

	const legendEntitlements = await db.query.entitlements.findMany({
		where: and(
			eq(entitlements.userId, userId),
			eq(entitlements.entitlementType, cohortRoleType.id),
			isNull(entitlements.deletedAt),
			or(
				isNull(entitlements.expiresAt),
				gt(entitlements.expiresAt, sql`CURRENT_TIMESTAMP`),
			),
			sql`JSON_UNQUOTE(JSON_EXTRACT(${entitlements.metadata}, '$.discordRoleId')) = ${DISCORD_LEGEND_ROLE_ID}`,
		),
	})
	const [legend] = legendEntitlements
	if (!legend) return null

	const { before, after } = await getLegendCohortCountsAfterPurchaseLoss({
		userId,
		productId,
	})
	if (before < LEGEND_COHORT_THRESHOLD || after >= LEGEND_COHORT_THRESHOLD)
		return null

	const result = await removeDiscordRole(userId, DISCORD_LEGEND_ROLE_ID)
	if (result.status === 'error') throw new Error(result.reason)

	await db
		.update(entitlements)
		.set({ deletedAt: new Date() })
		.where(
			and(
				inArray(
					entitlements.id,
					legendEntitlements.map((row) => row.id),
				),
				isNull(entitlements.deletedAt),
			),
		)
	return {
		entitlementId: legend.id,
		discordRoleId: DISCORD_LEGEND_ROLE_ID,
		result,
	}
}
