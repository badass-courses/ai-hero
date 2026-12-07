import { db } from '@/db'
import { entitlements, entitlementTypes } from '@/db/schema'
import { inngest } from '@/inngest/inngest.server'
import { EARLY_ACCESS_REVOKE_EVENT } from '@/inngest/events/early-access'
import { DISCORD_LEGEND_ROLE_ID } from '@/lib/discord-legend'
import {
	findLiveDiscordRoleEntitlements,
	getDiscordRoleEntitlementTypeIds,
} from '@/lib/discord-role-entitlement-queries'
import { removeDiscordRole } from '@/lib/discord-utils'
import { EntitlementSourceType } from '@/lib/entitlement-source-type'
import { revokeLegendIfBelowThreshold } from '@/lib/revoke-legend-discord-role'
import { log } from '@/server/logger'
import { and, eq, isNull } from 'drizzle-orm'

import { PURCHASE_STATUS_UPDATED_EVENT } from '@coursebuilder/core/events/commerce'

import { partitionDiscordRoleRemovals } from './discord-role-retention'

/**
 * Runs one at a time. Two concurrent refunds that grant the same role would
 * each see the other's entitlement as live and both skip the removal. The
 * status event carries only the charge id, not the user, so this can't be
 * keyed per user; refunds are rare enough that a single lane is fine.
 */
export const removePurchaseRoleDiscordConfig = {
	id: `remove-purchase-role-discord`,
	name: 'Remove Purchase Role Discord',
	concurrency: {
		scope: 'env',
		key: '"remove-purchase-role-discord"',
		limit: 1,
	},
} as const

export const removePurchaseRoleDiscord = inngest.createFunction(
	removePurchaseRoleDiscordConfig,
	[
		{
			event: PURCHASE_STATUS_UPDATED_EVENT,
			// Disputes remove their own roles so a win can restore them.
			if: 'event.data.status == "Refunded" || event.data.status == "Banned"',
		},
		{ event: EARLY_ACCESS_REVOKE_EVENT },
	],
	async ({ event, step, db: adapter }) => {
		const purchase = await step.run('get purchase', async () => {
			const current =
				event.name === EARLY_ACCESS_REVOKE_EVENT
					? await adapter.getPurchase(event.data.purchaseId)
					: await adapter.getPurchaseForStripeCharge(
							'stripeChargeId' in event.data ? event.data.stripeChargeId : '',
						)
			if (
				event.name === EARLY_ACCESS_REVOKE_EVENT &&
				(!current ||
					current.status !== 'Refunded' ||
					current.fields?.earlyAccess !== true ||
					current.fields?.invoiceId !== event.data.invoiceId ||
					current.merchantChargeId)
			)
				throw new Error('Early-access revoke identity/status mismatch')
			return current
		})

		if (!purchase || !purchase.userId) {
			throw new Error('No purchase found')
		}

		const user = await step.run('get user', async () => {
			return adapter.getUserById(purchase.userId as string)
		})

		if (!user) {
			throw new Error('No user found')
		}

		// Get the product to determine what type of purchase this was
		const product = await step.run('get product', async () => {
			return adapter.getProduct(purchase.productId as string)
		})

		if (!product) {
			log.warn('Product not found for purchase', {
				purchaseId: purchase.id,
				productId: purchase.productId,
				userId: user.id,
			})
			return {
				status: 'skipped',
				reason: 'Product not found',
				userId: user.id,
				purchaseId: purchase.id,
			}
		}

		const statusChargeId =
			event.name === PURCHASE_STATUS_UPDATED_EVENT
				? event.data.stripeChargeId
				: undefined

		// Find all Discord role entitlements for this purchase
		const discordRoleEntitlements = await step.run(
			'get discord role entitlements for purchase',
			async () => {
				// Get all Discord role entitlement types
				const cohortDiscordRoleType = await db.query.entitlementTypes.findFirst(
					{
						where: eq(entitlementTypes.name, 'cohort_discord_role'),
					},
				)

				const workshopDiscordRoleType =
					await db.query.entitlementTypes.findFirst({
						where: eq(entitlementTypes.name, 'workshop_discord_role'),
					})

				const discordEntitlementTypeIds = [
					cohortDiscordRoleType?.id,
					workshopDiscordRoleType?.id,
				].filter(Boolean)

				if (discordEntitlementTypeIds.length === 0) {
					return []
				}

				// Include soft-deleted rows: entitlement cleanup can run first,
				// but these rows still identify the Discord roles to remove.
				const userDiscordEntitlements = await db.query.entitlements.findMany({
					where: and(
						eq(entitlements.userId, user.id),
						eq(entitlements.sourceType, EntitlementSourceType.PURCHASE),
						eq(entitlements.sourceId, purchase.id),
					),
				})

				return userDiscordEntitlements.filter(
					(entitlement) =>
						discordEntitlementTypeIds.includes(entitlement.entitlementType) &&
						// On status events, the cohort count decides Legend eligibility.
						!(
							event.name === PURCHASE_STATUS_UPDATED_EVENT &&
							entitlement.entitlementType === cohortDiscordRoleType?.id &&
							entitlement.metadata?.discordRoleId === DISCORD_LEGEND_ROLE_ID
						),
				)
			},
		)

		const purchaseRoleResults = await step.run(
			'remove purchase Discord roles and retire grants',
			async () => {
				if (discordRoleEntitlements.length === 0) return []

				// Re-read live grants on every attempt: a new grant can arrive
				// between a Discord failure and its retry.
				const roleTypeIds = await getDiscordRoleEntitlementTypeIds()
				const liveEntitlements = await findLiveDiscordRoleEntitlements({
					userId: user.id,
					roleTypeIds,
				})
				const { remove, keep } = partitionDiscordRoleRemovals({
					refundedPurchaseId: purchase.id,
					refundedEntitlements: discordRoleEntitlements.map((e) => ({
						id: e.id,
						sourceType: e.sourceType,
						sourceId: e.sourceId,
						metadata: e.metadata as { discordRoleId?: unknown } | null,
					})),
					liveEntitlements,
				})

				for (const kept of keep) {
					log.info(
						'Skipped Discord role removal: still granted by another entitlement',
						{
							purchaseId: purchase.id,
							discordRoleId: kept.discordRoleId,
							reason: 'role_granted_by_other_live_entitlement',
						},
					)
				}

				// One step attempts the whole batch before retrying. Putting each
				// failure in its own step would block later removals until it settles.
				const attemptedRoleIds = new Set<string>()
				const failures = new Map<string, unknown>()
				const results = []
				for (const { entitlementId, discordRoleId } of remove) {
					if (attemptedRoleIds.has(discordRoleId)) continue
					attemptedRoleIds.add(discordRoleId)
					try {
						const result = await removeDiscordRole(user.id, discordRoleId)
						if (result.status === 'error') throw new Error(result.reason)
						results.push({ entitlementId, discordRoleId, result })
					} catch (error) {
						failures.set(discordRoleId, error)
						log.warn('Purchase Discord role removal failed', {
							purchaseId: purchase.id,
							userId: user.id,
							discordRoleId,
							error: error instanceof Error ? error.message : String(error),
						})
					}
				}

				for (const entitlement of discordRoleEntitlements) {
					const discordRoleId = entitlement.metadata?.discordRoleId
					if (!discordRoleId) {
						log.warn('Discord role entitlement missing role ID', {
							entitlementId: entitlement.id,
							purchaseId: purchase.id,
							userId: user.id,
						})
						continue
					}
					if (failures.has(discordRoleId)) continue

					await db
						.update(entitlements)
						.set({ deletedAt: new Date() })
						.where(
							and(
								eq(entitlements.id, entitlement.id),
								isNull(entitlements.deletedAt),
							),
						)
					log.info('Discord role entitlement retired', {
						entitlementId: entitlement.id,
						purchaseId: purchase.id,
						userId: user.id,
						discordRoleId,
					})
				}

				if (failures.size > 0) {
					throw new AggregateError(
						[...failures.values()],
						`Purchase Discord cleanup had ${failures.size} failed role removals`,
					)
				}

				return results
			},
		)

		const removalResults = [...purchaseRoleResults]
		if (statusChargeId && product.type === 'cohort') {
			const legendRemoval = await step.run(
				'revoke Legend if below cohort threshold',
				async () => {
					// Status events can arrive before the purchase write. Read inside
					// the step so a retry doesn't reuse the original purchase snapshot.
					const current =
						await adapter.getPurchaseForStripeCharge(statusChargeId)
					if (current?.status !== 'Refunded' && current?.status !== 'Banned') {
						throw new Error(
							'Refunded or banned purchase status is not yet persisted',
						)
					}
					return revokeLegendIfBelowThreshold(user.id)
				},
			)
			if (legendRemoval) removalResults.push(legendRemoval)
		}

		if (discordRoleEntitlements.length === 0 && removalResults.length === 0) {
			log.info('No Discord role entitlements found for purchase', {
				purchaseId: purchase.id,
				userId: user.id,
				productType: product.type,
			})
			return {
				status: 'skipped',
				reason: 'No Discord role entitlements found for this purchase',
				userId: user.id,
				purchaseId: purchase.id,
			}
		}

		log.info('Removed Discord roles for refunded purchase', {
			purchaseId: purchase.id,
			userId: user.id,
			productType: product.type,
			rolesRemoved: removalResults.length,
			removalResults,
		})

		return {
			status: 'success',
			userId: user.id,
			purchaseId: purchase.id,
			productType: product.type,
			rolesRemoved: removalResults.length,
			removalResults,
		}
	},
)
