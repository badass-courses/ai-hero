import { db, type DbExecutor } from '@/db'
import {
	coupon,
	entitlements,
	merchantSession,
	organizationMemberships,
	products,
	purchases,
} from '@/db/schema'
import {
	EntitlementSourceType,
	softDeleteEntitlementsForPurchase,
} from '@/lib/entitlements'
import {
	liveSeatQuantityReader,
	type SeatQuantityReader,
} from '@/lib/bulk-purchase-seat-quantity'
import {
	endCrashCourseSeatAlumniCredit,
	grantsCrashCourseAlumniCredit,
} from '@/lib/crash-course-seat-alumni-credit'
import { partitionDiscordRoleRemovals } from '@/inngest/functions/discord/discord-role-retention'
import { getDiscordAccount } from '@/lib/discord-query'
import {
	findLiveDiscordRoleEntitlements,
	getDiscordRoleEntitlementTypeIds,
} from '@/lib/discord-role-entitlement-queries'
import { removeDiscordRole } from '@/lib/discord-utils'
import { invalidatePurchaseCounts } from '@/lib/purchase-count-invalidation'
import { updatePurchaseFields } from '@/lib/purchase-fields-write'
import { revokeLegendIfBelowThreshold } from '@/lib/revoke-legend-discord-role'
import { isTeamPurchaseManagerRole } from '@/lib/team-roles'
import { log } from '@/server/logger'
import { bustSessionAccessForUser } from '@/server/session-access-runtime'
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'

/**
 * Get all purchases related to a bulk purchase (original + all redeemed seats)
 * @param originalPurchase - The original bulk purchase
 * @returns Array of all related purchases
 */
export async function getAllRelatedPurchases(originalPurchase: any) {
	if (!originalPurchase.bulkCouponId) {
		// Not a bulk purchase, return just the original
		return [originalPurchase]
	}

	// Add-seat purchases can share a coupon. A surviving paid parent still
	// funds some claimed seats: releaseSharedCouponSeats ends only the extra.
	if (await hasSurvivingBulkParent(originalPurchase)) {
		return [originalPurchase]
	}

	// Find all purchases that redeemed this bulk coupon
	const redeemedPurchases = [
		...(await db.query.purchases.findMany({
			where: eq(purchases.redeemedBulkCouponId, originalPurchase.bulkCouponId),
			with: {
				user: true,
			},
		})),
		...(await findSingleSeatClaims(originalPurchase)),
	]

	await log.info('bulk_refund.found_related_purchases', {
		originalPurchaseId: originalPurchase.id,
		bulkCouponId: originalPurchase.bulkCouponId,
		redeemedPurchasesCount: redeemedPurchases.length,
		redeemedUserIds: redeemedPurchases.map((p) => p.userId),
	})

	return [originalPurchase, ...redeemedPurchases]
}

/**
 * Course Builder used to record a seat claimed while the coupon's cap was 1
 * under couponId instead of redeemedBulkCouponId. Such a seat costs nothing; a
 * paid purchase is never a claim. couponId has no index, so never lock this
 * read.
 */
async function findSingleSeatClaims(parent: {
	bulkCouponId: string
	productId: string
}) {
	const claims = await db.query.purchases.findMany({
		where: and(
			eq(purchases.couponId, parent.bulkCouponId),
			eq(purchases.productId, parent.productId),
			isNull(purchases.bulkCouponId),
			isNull(purchases.redeemedBulkCouponId),
		),
		with: { user: true },
	})
	return claims.filter((claim) => Number(claim.totalAmount) === 0)
}

async function hasSurvivingBulkParent(originalPurchase: any) {
	if (!originalPurchase.bulkCouponId) return false
	const parents = await db.query.purchases.findMany({
		where: eq(purchases.bulkCouponId, originalPurchase.bulkCouponId),
	})
	return parents.some(
		(parent) =>
			parent.id !== originalPurchase.id &&
			(parent.status === 'Valid' || parent.status === 'Restricted'),
	)
}

const isLive = (purchase: { status: string }) =>
	purchase.status === 'Valid' || purchase.status === 'Restricted'

/** End one purchase: its entitlements and its status, for parents and seats. */
async function endPurchase(purchaseId: string, executor: DbExecutor) {
	const result = await softDeleteEntitlementsForPurchase(purchaseId, executor)
	const statusResult = await executor
		.update(purchases)
		.set({ status: 'Refunded' })
		.where(eq(purchases.id, purchaseId))
	return { result, statusResult }
}

/** What this refund took off the shared coupon, kept on the refunded purchase. */
type SeatReleaseRecord = {
	couponId: string
	seats: number
	maxUses: number
	endedPurchaseIds: string[]
	releasedAt: string
}
const releaseRecordOf = (fields: unknown) =>
	(fields as { bulkSeatRelease?: SeatReleaseRecord } | null)?.bulkSeatRelease

type SeatRelease =
	| { status: 'held'; reason: string }
	| {
			status: 'released'
			record: SeatReleaseRecord
			/** Rows removed per seat by this run. Empty when a run before did it. */
			entitlementsRemoved: Map<string, number>
	  }

const held = (reason: string): SeatRelease => ({ status: 'held', reason })
const released = (
	record: SeatReleaseRecord,
	entitlementsRemoved = new Map<string, number>(),
): SeatRelease => ({ status: 'released', record, entitlementsRemoved })

/**
 * Refund one purchase whose bulk coupon another live purchase still funds:
 * take this purchase's seats off the coupon and end the newest claimed seats
 * the lower cap no longer covers.
 *
 * Two events can deliver one refund, and the step can retry. The release is
 * recorded on the refunded purchase in the same transaction, so it happens
 * once, and a retry gets the same ended seats back for the follow-up work.
 */
async function releaseSharedCouponSeats(
	originalPurchase: { id: string; bulkCouponId: string },
	readSeats: SeatQuantityReader,
): Promise<SeatRelease> {
	const couponId = originalPurchase.bulkCouponId
	const refunded = await db.query.purchases.findFirst({
		where: eq(purchases.id, originalPurchase.id),
	})
	if (!refunded) return held('purchase_not_found')
	const recorded = releaseRecordOf(refunded.fields)
	if (recorded) return released(recorded)

	// Remote read first: nothing below may wait on Stripe while holding locks.
	const session = refunded.merchantSessionId
		? await db.query.merchantSession.findFirst({
				where: eq(merchantSession.id, refunded.merchantSessionId),
			})
		: undefined
	const quantity = await readSeats({
		fields: refunded.fields,
		orderIdentifier: session?.identifier ?? null,
	})
	if ('hold' in quantity) return held(quantity.hold)

	// Found without locks here, then locked by primary key below. No new ones
	// can appear: a team's seats are now all recorded under redeemedBulkCouponId.
	const singleSeatClaims = await findSingleSeatClaims({
		bulkCouponId: couponId,
		productId: refunded.productId,
	})

	return db.transaction(async (tx): Promise<SeatRelease> => {
		// The coupon row first: redemptions and add-seat orders also start there,
		// so no seat can be claimed or bought until this commits.
		const [bulkCoupon] = await tx
			.select()
			.from(coupon)
			.where(eq(coupon.id, couponId))
			.for('update')
		if (!bulkCoupon) return held('coupon_not_found')
		const parents = await tx
			.select()
			.from(purchases)
			.where(eq(purchases.bulkCouponId, couponId))
			.for('update')
		const releasedMeanwhile = releaseRecordOf(
			parents.find((parent) => parent.id === refunded.id)?.fields,
		)
		if (releasedMeanwhile) return released(releasedMeanwhile)
		const survivors = parents.filter(
			(parent) => parent.id !== refunded.id && isLive(parent),
		)
		// The sibling ended too. A retry takes the full-refund path.
		if (survivors.length === 0)
			throw new Error('Surviving bulk purchase ended during the refund')

		// Every surviving purchase bought at least one seat. A cap of 0 or less
		// also means unlimited seats to Course Builder, so never write one.
		const maxUses = bulkCoupon.maxUses - quantity.seats
		if (maxUses < survivors.length) return held('coupon_cap_too_low')

		const claimed = await tx
			.select()
			.from(purchases)
			.where(eq(purchases.redeemedBulkCouponId, couponId))
			.for('update')
		if (singleSeatClaims.length > 0)
			claimed.push(
				...(await tx
					.select()
					.from(purchases)
					.where(
						inArray(
							purchases.id,
							singleSeatClaims.map(({ id }) => id),
						),
					)
					.for('update')),
			)
		const liveSeats = claimed
			.filter(isLive)
			.sort(
				(a, b) =>
					Number(b.createdAt) - Number(a.createdAt) || (a.id < b.id ? 1 : -1),
			)
		const extra = liveSeats.slice(0, Math.max(0, liveSeats.length - maxUses))

		const entitlementsRemoved = new Map<string, number>()
		for (const seat of extra) {
			const { result } = await endPurchase(seat.id, tx)
			entitlementsRemoved.set(seat.id, result.rowsAffected || 0)
		}
		// Give the ended seats' uses back, or seats bought later on this coupon
		// could not be claimed. Never report more used than the new cap.
		const usedCount = Math.max(
			liveSeats.length - extra.length,
			Math.min(bulkCoupon.usedCount - extra.length, maxUses),
		)
		await tx
			.update(coupon)
			.set({ maxUses, usedCount })
			.where(eq(coupon.id, couponId))
		const record: SeatReleaseRecord = {
			couponId,
			seats: quantity.seats,
			maxUses,
			endedPurchaseIds: extra.map((seat) => seat.id),
			releasedAt: new Date().toISOString(),
		}
		await updatePurchaseFields({
			purchaseId: refunded.id,
			patch: { bulkSeatRelease: record },
			executor: tx,
		})
		return released(record, entitlementsRemoved)
	})
}

/** A team that keeps paid seats keeps the people who manage it. */
async function managesTeam(userId: string, organizationId: string) {
	const membership = await db.query.organizationMemberships.findFirst({
		where: and(
			eq(organizationMemberships.userId, userId),
			eq(organizationMemberships.organizationId, organizationId),
		),
		with: { organizationMembershipRoles: { with: { role: true } } },
	})
	return (membership?.organizationMembershipRoles ?? []).some(
		({ active, deletedAt, role }) =>
			active &&
			!deletedAt &&
			role.active &&
			!role.deletedAt &&
			isTeamPurchaseManagerRole(role.name),
	)
}

/** End the Crash Course credit of everyone whose seat this refund ended. */
async function endSeatAlumniCredits(
	originalPurchaseId: string,
	seats: { id: string; userId: string | null; productId: string }[],
) {
	const handled = new Set<string>()
	for (const seat of seats) {
		if (!seat.userId || handled.has(seat.userId)) continue
		if (!grantsCrashCourseAlumniCredit(seat.productId)) continue
		handled.add(seat.userId)
		const { status, creditId } = await endCrashCourseSeatAlumniCredit(
			db,
			seat.userId,
		)
		const ids = {
			originalPurchaseId,
			purchaseId: seat.id,
			userId: seat.userId,
			creditEntitlementId: creditId,
		}
		if (status === 'ended') await log.info('bulk_refund.seat_credit_ended', ids)
		// Possible, not proven: only the Stripe checkout names the credit it spent.
		if (status === 'used')
			await log.warn('bulk_refund.seat_credit_possible_loss', ids)
	}
}

/**
 * Remove organization membership for a user from a specific organization
 * Only removes if the user is not the owner and it's not their personal org
 * @param userId - The user ID to remove
 * @param organizationId - The organization to remove them from
 */
export async function removeOrganizationMembership(
	userId: string,
	organizationId: string,
) {
	try {
		// Find the membership
		const membership = await db.query.organizationMemberships.findFirst({
			where: and(
				eq(organizationMemberships.userId, userId),
				eq(organizationMemberships.organizationId, organizationId),
			),
		})

		if (!membership) {
			await log.warn('bulk_refund.membership_not_found', {
				userId,
				organizationId,
			})
			return { removed: false, reason: 'membership_not_found' }
		}

		// Check if user is an owner of this organization
		// For now, we'll be conservative and not remove memberships for safety
		// In a real implementation, you'd query the organizationRoles table
		const isOwner = membership.role === 'owner'

		if (isOwner) {
			await log.warn('bulk_refund.cannot_remove_owner', {
				userId,
				organizationId,
				membershipId: membership.id,
			})
			return { removed: false, reason: 'is_owner' }
		}

		// Session access is loaded through membership. Preserve it for any live
		// grant (including manual grants) or paid purchase in this organization.
		const remainingEntitlements = await db.query.entitlements.findMany({
			where: and(
				eq(entitlements.organizationMembershipId, membership.id),
				isNull(entitlements.deletedAt),
			),
		})
		const remainingPurchase = await db.query.purchases.findFirst({
			where: and(
				eq(purchases.userId, userId),
				eq(purchases.organizationId, organizationId),
				inArray(purchases.status, ['Valid', 'Restricted']),
			),
		})
		if (
			remainingPurchase ||
			remainingEntitlements.some(
				(entitlement) =>
					!entitlement.expiresAt || entitlement.expiresAt > new Date(),
			)
		) {
			return { removed: false, reason: 'surviving_access' }
		}

		// Remove the organization membership
		await db
			.delete(organizationMemberships)
			.where(eq(organizationMemberships.id, membership.id))
		await bustSessionAccessForUser(userId)

		await log.info('bulk_refund.membership_removed', {
			userId,
			organizationId,
			membershipId: membership.id,
		})

		return { removed: true, membershipId: membership.id }
	} catch (error) {
		await log.error('bulk_refund.membership_removal_failed', {
			userId,
			organizationId,
			error: error instanceof Error ? error.message : String(error),
		})
		throw error
	}
}

class BulkRefundDiscordError extends AggregateError {}

async function revokeRefundedSeatDiscordRoles({
	userId,
	purchaseId,
	roleTypeIds,
}: {
	userId: string
	purchaseId: string
	roleTypeIds: string[]
}) {
	// Bulk cleanup already retired the seat grants. Read the tombstones so a
	// retry can still find the role IDs, without touching other purchases.
	const refundedEntitlements = await db.query.entitlements.findMany({
		where: and(
			eq(entitlements.userId, userId),
			eq(entitlements.sourceType, EntitlementSourceType.PURCHASE),
			eq(entitlements.sourceId, purchaseId),
			inArray(entitlements.entitlementType, roleTypeIds),
			isNotNull(entitlements.deletedAt),
		),
		columns: { id: true, sourceType: true, sourceId: true, metadata: true },
	})
	if (refundedEntitlements.length === 0) return []

	const liveEntitlements = await findLiveDiscordRoleEntitlements({
		userId,
		roleTypeIds,
	})
	const { remove, keep } = partitionDiscordRoleRemovals({
		refundedPurchaseId: purchaseId,
		refundedEntitlements,
		liveEntitlements,
	})
	const rolesToRemove = new Set(
		remove.map(({ discordRoleId }) => discordRoleId),
	)
	const linked =
		rolesToRemove.size > 0 && Boolean(await getDiscordAccount(userId))
	let removed = 0
	let skipped = 0
	const failures: unknown[] = []
	for (const discordRoleId of rolesToRemove) {
		if (!linked) {
			skipped++
			continue
		}
		try {
			const result = await removeDiscordRole(userId, discordRoleId)
			if (result.status === 'error') throw new Error(result.reason)
			if (result.status === 'success') removed++
			else skipped++
		} catch (error) {
			failures.push(error)
			await log.warn('bulk_refund.discord_role_removal_failed', {
				userId,
				purchaseId,
				discordRoleId,
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}
	await log.info('bulk_refund.discord_roles_removed', {
		userId,
		purchaseId,
		rolesRemoved: removed,
		rolesKept: new Set(keep.map(({ discordRoleId }) => discordRoleId)).size,
		rolesSkipped: skipped,
		rolesFailed: failures.length,
	})
	return failures
}

/**
 * Comprehensive refund for bulk purchases - removes all team member access
 * @param originalPurchase - The original bulk purchase to refund
 * @returns Summary of refund operations
 */
export async function refundBulkPurchaseEntitlements(
	originalPurchase: any,
	{
		readSeats = liveSeatQuantityReader,
	}: { readSeats?: SeatQuantityReader } = {},
) {
	const startTime = Date.now()

	try {
		// Step 1: Get all related purchases (original + claimed seats)
		const allPurchases = await getAllRelatedPurchases(originalPurchase)

		await log.info('bulk_refund.starting_refund', {
			originalPurchaseId: originalPurchase.id,
			bulkCouponId: originalPurchase.bulkCouponId,
			organizationId: originalPurchase.organizationId,
			totalPurchasesToRefund: allPurchases.length,
			affectedUserIds: allPurchases.map((p) => p.userId),
		})

		// Step 2: Remove entitlements and update purchase status for all purchases
		const entitlementResults = []
		const purchaseStatusResults = []

		const refundedPurchases = []
		for (const purchase of allPurchases) {
			const cleanup = async (executor: DbExecutor) => {
				if (purchase.id !== originalPurchase.id) {
					// Lock every parent sharing the coupon in the same transaction as
					// seat deletion/status update. Discovery alone is not authoritative.
					const parents = await executor
						.select()
						.from(purchases)
						.where(eq(purchases.bulkCouponId, originalPurchase.bulkCouponId))
						.for('update')
					if (
						parents.some(
							(parent) =>
								parent.id !== originalPurchase.id &&
								(parent.status === 'Valid' || parent.status === 'Restricted'),
						)
					)
						return null
				}
				return endPurchase(purchase.id, executor)
			}
			const cleaned =
				purchase.id === originalPurchase.id
					? await cleanup(db)
					: await db.transaction(cleanup)
			if (!cleaned) continue
			await invalidatePurchaseCounts()
			refundedPurchases.push(purchase)
			const { result, statusResult } = cleaned
			entitlementResults.push({
				purchaseId: purchase.id,
				userId: purchase.userId,
				rowsAffected: result.rowsAffected || 0,
			})

			purchaseStatusResults.push({
				purchaseId: purchase.id,
				userId: purchase.userId,
				statusUpdated: (statusResult.rowsAffected || 0) > 0,
			})

			// Source-scoped deletion above already includes Discord grants.
			// Do not widen deletion to other purchases in the organization.
		}

		// Step 2b: another live purchase still funds this coupon, so only this
		// purchase's share of the seats ends. The steps below then treat those
		// seats exactly like the seats of a full refund.
		let seatRelease: SeatRelease | null = null
		let organizationId = originalPurchase.organizationId
		if (await hasSurvivingBulkParent(originalPurchase)) {
			seatRelease = await releaseSharedCouponSeats(originalPurchase, readSeats)
			if (seatRelease.status === 'held') {
				await log.error('bulk_refund.held_for_review', {
					originalPurchaseId: originalPurchase.id,
					bulkCouponId: originalPurchase.bulkCouponId,
					reason: seatRelease.reason,
				})
			} else {
				const { record, entitlementsRemoved } = seatRelease
				await invalidatePurchaseCounts()
				// Add-seat orders can record no organization; the coupon has it.
				organizationId ??= (
					await db.query.coupon.findFirst({
						where: eq(coupon.id, record.couponId),
						columns: { organizationId: true },
					})
				)?.organizationId
				const endedSeats = record.endedPurchaseIds.length
					? await db.query.purchases.findMany({
							where: and(
								inArray(purchases.id, record.endedPurchaseIds),
								eq(purchases.status, 'Refunded'),
							),
							with: { user: true },
						})
					: []
				for (const seat of endedSeats) {
					// A seat claimed just before the refund can be fulfilled just after
					// it. Repeating this lets the next delivery or retry end those rows.
					const late = await softDeleteEntitlementsForPurchase(seat.id)
					refundedPurchases.push(seat)
					entitlementResults.push({
						purchaseId: seat.id,
						userId: seat.userId,
						rowsAffected:
							(entitlementsRemoved.get(seat.id) ?? 0) +
							(late.rowsAffected || 0),
					})
					purchaseStatusResults.push({
						purchaseId: seat.id,
						userId: seat.userId,
						statusUpdated: entitlementsRemoved.has(seat.id),
					})
				}
				await log.info('bulk_refund.shared_coupon_seats_released', {
					originalPurchaseId: originalPurchase.id,
					bulkCouponId: record.couponId,
					seatsReleased: record.seats,
					maxUses: record.maxUses,
					endedPurchaseIds: record.endedPurchaseIds,
				})
			}
		}

		// Step 3: Remove organization memberships for redeemed users only
		// Keep the original purchaser in their organization (it might be their personal org)
		const membershipResults = []
		const redeemedPurchases = refundedPurchases.filter(
			(p) => p.id !== originalPurchase.id,
		)

		for (const purchase of redeemedPurchases) {
			// Extra safety: Never remove the original purchaser's organization membership
			// even if they claimed a seat for themselves
			if (organizationId && purchase.userId !== originalPurchase.userId) {
				if (seatRelease && (await managesTeam(purchase.userId, organizationId)))
					continue
				const result = await removeOrganizationMembership(
					purchase.userId,
					organizationId,
				)
				membershipResults.push({
					userId: purchase.userId,
					...result,
				})
			} else if (purchase.userId === originalPurchase.userId) {
				await log.info('bulk_refund.skipped_original_purchaser_membership', {
					originalPurchaseId: originalPurchase.id,
					userId: purchase.userId,
					reason: 'original_purchaser_should_keep_org_access',
				})
			}
		}

		// Step 4: Revoke bulk coupon to prevent further invitations
		let couponRevoked = false
		if (
			originalPurchase.bulkCouponId &&
			!(await hasSurvivingBulkParent(originalPurchase))
		) {
			try {
				const revokeResult = await revokeBulkCouponInviteAbility(
					originalPurchase.bulkCouponId,
				)
				couponRevoked = revokeResult.revoked
			} catch (error) {
				await log.error('bulk_refund.coupon_revocation_error', {
					originalPurchaseId: originalPurchase.id,
					bulkCouponId: originalPurchase.bulkCouponId,
					error: error instanceof Error ? error.message : String(error),
				})
				throw error
			}
		}

		await endSeatAlumniCredits(originalPurchase.id, redeemedPurchases)

		// Only redeemed seats need this path. The purchase-status workflow
		// handles the original buyer's own purchase.
		const discordFailures: unknown[] = []
		if (redeemedPurchases.length > 0) {
			const roleTypeIds = await getDiscordRoleEntitlementTypeIds()
			for (const seat of redeemedPurchases) {
				if (!seat.userId) continue
				try {
					if (roleTypeIds.length > 0) {
						const failures = await revokeRefundedSeatDiscordRoles({
							userId: seat.userId,
							purchaseId: seat.id,
							roleTypeIds,
						})
						discordFailures.push(...failures)
					}
				} catch (error) {
					discordFailures.push(error)
				}

				if (!seat.productId) continue
				try {
					const product = await db.query.products.findFirst({
						where: eq(products.id, seat.productId),
						columns: { type: true },
					})
					if (product?.type === 'cohort') {
						await revokeLegendIfBelowThreshold(seat.userId)
					}
				} catch (error) {
					discordFailures.push(error)
					await log.warn('bulk_refund.legend_recheck_failed', {
						userId: seat.userId,
						purchaseId: seat.id,
						error: error instanceof Error ? error.message : String(error),
					})
				}
			}
		}

		const totalEntitlementsRemoved = entitlementResults.reduce(
			(sum, result) => sum + result.rowsAffected,
			0,
		)
		const totalMembershipsRemoved = membershipResults.filter(
			(r) => r.removed,
		).length
		const totalPurchasesMarkedRefunded = purchaseStatusResults.filter(
			(r) => r.statusUpdated,
		).length

		await log.info('bulk_refund.completed', {
			originalPurchaseId: originalPurchase.id,
			bulkCouponId: originalPurchase.bulkCouponId,
			duration: Date.now() - startTime,
			totalPurchasesRefunded: refundedPurchases.length,
			totalEntitlementsRemoved,
			totalMembershipsRemoved,
			totalPurchasesMarkedRefunded,
			couponRevoked,
			affectedUsers: refundedPurchases.length,
			discordFailures: discordFailures.length,
		})

		if (discordFailures.length > 0) {
			throw new BulkRefundDiscordError(
				discordFailures,
				`Bulk refund had ${discordFailures.length} Discord cleanup failures`,
			)
		}

		return {
			success: true,
			originalPurchaseId: originalPurchase.id,
			totalPurchasesRefunded: refundedPurchases.length,
			totalEntitlementsRemoved,
			totalMembershipsRemoved,
			totalPurchasesMarkedRefunded,
			couponRevoked,
			heldForReview:
				seatRelease?.status === 'held' ? seatRelease.reason : null,
			affectedUsers: refundedPurchases.map((p) => ({
				userId: p.userId,
				purchaseId: p.id,
				email: p.user?.email,
			})),
			entitlementResults,
			membershipResults,
			purchaseStatusResults,
		}
	} catch (error) {
		await log.error('bulk_refund.failed', {
			originalPurchaseId: originalPurchase.id,
			bulkCouponId: originalPurchase.bulkCouponId,
			duration: Date.now() - startTime,
			error: error instanceof Error ? error.message : String(error),
		})

		if (error instanceof BulkRefundDiscordError) throw error

		return {
			success: false,
			originalPurchaseId: originalPurchase.id,
			error: error instanceof Error ? error.message : String(error),
			affectedUsers: [],
		}
	}
}

/**
 * Check if a purchase is a bulk purchase that affects multiple users
 * @param purchase - The purchase to check
 * @returns Boolean indicating if this is a bulk purchase
 */
export function isBulkPurchase(purchase: any): boolean {
	return Boolean(purchase.bulkCouponId)
}

/**
 * Revoke bulk coupon invite ability by setting its status to inactive
 * @param bulkCouponId - The bulk coupon ID to revoke
 */
export async function revokeBulkCouponInviteAbility(bulkCouponId: string) {
	try {
		// Set coupon status to 0 (inactive) to prevent further invitations
		const result = await db
			.update(coupon)
			.set({
				status: 0, // 0 = inactive, 1 = active
			})
			.where(eq(coupon.id, bulkCouponId))

		await log.info('bulk_refund.coupon_revoked', {
			bulkCouponId,
			rowsAffected: result.rowsAffected || 0,
		})

		return {
			revoked: true,
			rowsAffected: result.rowsAffected || 0,
		}
	} catch (error) {
		await log.error('bulk_refund.coupon_revocation_failed', {
			bulkCouponId,
			error: error instanceof Error ? error.message : String(error),
		})
		throw error
	}
}
