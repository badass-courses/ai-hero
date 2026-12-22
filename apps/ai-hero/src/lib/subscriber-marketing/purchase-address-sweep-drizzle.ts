import type { DbExecutor } from '@/db/client'
import { contactSyncCursor } from '@/db/contact-sync-schema'
import { contactEvent, entitlements, purchases, users } from '@/db/schema'
import { EntitlementSourceType } from '@/lib/entitlement-source-type'
import {
	drovrEntitlementEventsFor,
	includedEntitlementFacts,
} from '@/lib/included-product-entitlement-events'
import { hasIncludedProductEntitlements } from '@/lib/included-product-policy'
import {
	and,
	asc,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
} from 'drizzle-orm'

import { REPLAY_PURCHASE_STATUSES } from './contact-ownership-statuses'
import { readContactOwners } from './drovr-owner-address-drizzle'
import { drovrPurchaseRecordedEventsFor } from './drovr-purchase-resolve'
import {
	decodeSweepCursor,
	encodeSweepCursor,
	type SweepCursor,
	type SweepFact,
	type SweepPorts,
	type SweepPurchase,
} from './purchase-address-sweep'

export const PURCHASE_ADDRESS_SWEEP_CURSOR_NAME = 'purchase-address-sweep'

const purchaseReference = (purchaseId: string) =>
	`ai-hero:purchase:${purchaseId}`
const grantReference = (entitlementId: string) =>
	`ai-hero:entitlement:${entitlementId}`

export function createPurchaseAddressSweepStore(db: DbExecutor): Pick<
	SweepPorts,
	'readPage' | 'contactOwners'
> & {
	readCursor(): Promise<SweepCursor | null>
	writeCursor(cursor: SweepCursor | null): Promise<void>
} {
	/** Contacts with a ContactEvent, per providerReference. */
	async function readHolders(references: string[]) {
		const holders = new Map<string, Set<string>>()
		if (references.length === 0) return holders
		const rows = await db
			.select({
				reference: contactEvent.providerReference,
				contactId: contactEvent.contactId,
			})
			.from(contactEvent)
			.where(
				and(
					inArray(contactEvent.providerReference, references),
					inArray(contactEvent.eventType, [
						'purchase.recorded',
						'entitlement.granted',
					]),
				),
			)
		for (const row of rows) {
			holders.set(
				row.reference,
				(holders.get(row.reference) ?? new Set()).add(row.contactId),
			)
		}
		return holders
	}

	async function readPage(
		args: Parameters<SweepPorts['readPage']>[0],
	): Promise<SweepPurchase[]> {
		const after = args.after ? new Date(args.after.createdAt) : undefined
		const orders = await db
			.select({
				id: purchases.id,
				userId: purchases.userId,
				productId: purchases.productId,
				status: purchases.status,
				totalAmount: purchases.totalAmount,
				createdAt: purchases.createdAt,
				email: users.email,
			})
			.from(purchases)
			.innerJoin(users, eq(users.id, purchases.userId))
			.where(
				and(
					isNotNull(purchases.userId),
					inArray(purchases.status, [...REPLAY_PURCHASE_STATUSES]),
					gte(purchases.createdAt, new Date(args.since)),
					lt(purchases.createdAt, new Date(args.until)),
					args.after && after
						? or(
								gt(purchases.createdAt, after),
								and(
									eq(purchases.createdAt, after),
									gt(purchases.id, args.after.purchaseId),
								),
							)
						: undefined,
				),
			)
			.orderBy(asc(purchases.createdAt), asc(purchases.id))
			.limit(args.limit)

		const bundles = orders.filter((order) =>
			hasIncludedProductEntitlements(order.productId),
		)
		const grantRows = bundles.length
			? await db
					.select({
						id: entitlements.id,
						userId: entitlements.userId,
						sourceId: entitlements.sourceId,
						metadata: entitlements.metadata,
						createdAt: entitlements.createdAt,
						deletedAt: entitlements.deletedAt,
						email: users.email,
					})
					.from(entitlements)
					.innerJoin(users, eq(users.id, entitlements.userId))
					.where(
						and(
							inArray(
								entitlements.sourceId,
								bundles.map((order) => order.id),
							),
							eq(entitlements.sourceType, EntitlementSourceType.PURCHASE),
							isNull(entitlements.deletedAt),
						),
					)
			: []
		const grants = grantRows.flatMap((row) =>
			includedEntitlementFacts([row])
				.filter((fact) => fact.change === 'granted')
				.map((fact) => ({ ...fact, email: row.email, purchaseId: row.sourceId })),
		)
		const holders = await readHolders([
			...orders.map((order) => purchaseReference(order.id)),
			...grants.map((grant) => grantReference(grant.entitlementId)),
		])
		const recordedOn = (reference: string) => ({
			reference,
			holders: holders.get(reference) ?? new Set<string>(),
		})
		const grantsByPurchase = new Map<string, SweepFact[]>()
		for (const { purchaseId, ...grant } of grants) {
			if (!purchaseId) continue
			const facts = grantsByPurchase.get(purchaseId) ?? []
			facts.push({
				kind: 'grant',
				ownerUserId: grant.userId,
				email: grant.email,
				...recordedOn(grantReference(grant.entitlementId)),
				eventsFor: (contactId) => drovrEntitlementEventsFor(grant, contactId),
			})
			grantsByPurchase.set(purchaseId, facts)
		}
		return orders.flatMap((order) => {
			if (!order.userId) return []
			const purchasedAt = order.createdAt.toISOString()
			return [
				{
					cursor: { createdAt: purchasedAt, purchaseId: order.id },
					facts: [
						{
							kind: 'purchase' as const,
							ownerUserId: order.userId,
							email: order.email,
							...recordedOn(purchaseReference(order.id)),
							eventsFor: async (contactId: string) =>
								drovrPurchaseRecordedEventsFor(
									{
										purchaseId: order.id,
										productId: order.productId,
										status: order.status,
										totalAmount: String(order.totalAmount),
										purchasedAt,
									},
									contactId,
								),
						},
						...(grantsByPurchase.get(order.id) ?? []),
					],
				},
			]
		})
	}

	const byName = eq(contactSyncCursor.name, PURCHASE_ADDRESS_SWEEP_CURSOR_NAME)
	return {
		readPage,
		contactOwners: (contactIds) => readContactOwners(db, contactIds),
		async readCursor() {
			const [row] = await db
				.select({ cursor: contactSyncCursor.cursor })
				.from(contactSyncCursor)
				.where(byName)
				.limit(1)
			return decodeSweepCursor(row?.cursor)
		},
		async writeCursor(cursor) {
			const value = encodeSweepCursor(cursor)
			await db
				.insert(contactSyncCursor)
				.values({ name: PURCHASE_ADDRESS_SWEEP_CURSOR_NAME, cursor: value })
				.onDuplicateKeyUpdate({ set: { cursor: value } })
		},
	}
}
