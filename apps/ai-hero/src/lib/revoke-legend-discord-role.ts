import { db } from '@/db'
import { entitlements, entitlementTypes } from '@/db/schema'
import { DISCORD_LEGEND_ROLE_ID } from '@/lib/discord-legend'
import { removeDiscordRole } from '@/lib/discord-utils'
import {
	countActiveDistinctCohortPurchasesForUser,
	LEGEND_COHORT_THRESHOLD,
} from '@/lib/legend-cohort-count'
import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm'

function isGrandfathered(hold: unknown): boolean {
	return (
		typeof hold === 'object' &&
		hold !== null &&
		'kind' in hold &&
		hold.kind === 'grandfathered' &&
		'ruling' in hold &&
		typeof hold.ruling === 'string' &&
		hold.ruling.trim().length > 0
	)
}

/** A live grandfathered award keeps Legend even below the purchase threshold. */
export async function revokeLegendIfBelowThreshold(userId: string) {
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
	if (
		!legend ||
		legendEntitlements.some((row) => isGrandfathered(row.metadata?.legendHold))
	)
		return null

	const count = await countActiveDistinctCohortPurchasesForUser(userId)
	if (count >= LEGEND_COHORT_THRESHOLD) return null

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
