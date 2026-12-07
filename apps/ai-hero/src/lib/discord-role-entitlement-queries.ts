import { db } from '@/db'
import { entitlements, entitlementTypes } from '@/db/schema'
import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm'

export async function getDiscordRoleEntitlementTypeIds() {
	const types = await db.query.entitlementTypes.findMany({
		where: inArray(entitlementTypes.name, [
			'cohort_discord_role',
			'workshop_discord_role',
		]),
	})
	return types.map((type) => type.id)
}

export async function findLiveDiscordRoleEntitlements({
	userId,
	roleTypeIds,
}: {
	userId: string
	roleTypeIds: string[]
}) {
	if (roleTypeIds.length === 0) return []
	return db.query.entitlements.findMany({
		where: and(
			eq(entitlements.userId, userId),
			inArray(entitlements.entitlementType, roleTypeIds),
			isNull(entitlements.deletedAt),
			or(
				isNull(entitlements.expiresAt),
				gt(entitlements.expiresAt, sql`CURRENT_TIMESTAMP`),
			),
		),
		columns: { id: true, sourceType: true, sourceId: true, metadata: true },
	})
}
