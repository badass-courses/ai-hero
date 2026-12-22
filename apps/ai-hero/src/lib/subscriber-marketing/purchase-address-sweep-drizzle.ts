import type { DbExecutor } from '@/db/client'
import { contactSyncCursor } from '@/db/contact-sync-schema'
import {
	contactEvent,
	entitlements,
	purchases,
	purchaseUserTransfer,
	users,
} from '@/db/schema'
import { EntitlementSourceType } from '@/lib/entitlement-source-type'
import {
	drovrEntitlementEventsFor,
	includedEntitlementFacts,
} from '@/lib/included-product-entitlement-events'
import {
	hasIncludedProductEntitlements,
	INCLUDED_PRODUCTS,
} from '@/lib/included-product-policy'
import {
	and,
	asc,
	eq,
	exists,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
	sql,
} from 'drizzle-orm'

import { REPLAY_PURCHASE_STATUSES } from './contact-ownership-statuses'
import { readContactOwners } from './drovr-owner-address-drizzle'
import {
	drovrPurchaseRecordedEventsFor,
	purchaseRecordedSourceOf,
} from './drovr-purchase-resolve'
import {
	purchaseRecordedBuyerSemanticKey,
	purchaseRecordedOwnerSemanticKey,
	purchaseRecordedSemanticKey,
} from './lifecycle-contact-events'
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
	/** Contacts with a ContactEvent and its key, per providerReference. */
	async function readRecorded(references: string[]) {
		const recorded = new Map<string, Map<string, string[]>>()
		if (references.length === 0) return recorded
		const rows = await db
			.select({
				reference: contactEvent.providerReference,
				contactId: contactEvent.contactId,
				key: contactEvent.semanticIdempotencyKey,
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
			const contacts =
				recorded.get(row.reference) ?? new Map<string, string[]>()
			contacts.set(row.contactId, [
				...(contacts.get(row.contactId) ?? []),
				row.key,
			])
			recorded.set(row.reference, contacts)
		}
		return recorded
	}

	/**
	 * Bought, transferred, or given an included grant in the window. A
	 * transfer that restores a grant is a transfer, so it counts as one.
	 */
	const inWindow = (since: Date, until: Date) =>
		or(
			and(gte(purchases.createdAt, since), lt(purchases.createdAt, until)),
			exists(
				db
					.select({ one: sql`1` })
					.from(purchaseUserTransfer)
					.where(
						and(
							eq(purchaseUserTransfer.purchaseId, purchases.id),
							eq(purchaseUserTransfer.transferState, 'COMPLETED'),
							gte(purchaseUserTransfer.completedAt, since),
							lt(purchaseUserTransfer.completedAt, until),
						),
					),
			),
			and(
				inArray(purchases.productId, Object.keys(INCLUDED_PRODUCTS)),
				exists(
					db
						.select({ one: sql`1` })
						.from(entitlements)
						.where(
							and(
								eq(entitlements.sourceId, purchases.id),
								eq(entitlements.sourceType, EntitlementSourceType.PURCHASE),
								isNull(entitlements.deletedAt),
								gte(entitlements.createdAt, since),
								lt(entitlements.createdAt, until),
							),
						),
				),
			),
		)

	/** The purchase is still live, and this user still has this address. */
	async function purchaseStillTrue(read: {
		purchaseId: string
		userId: string | null
		email: string | null
	}) {
		const [now] = await db
			.select({
				userId: purchases.userId,
				status: purchases.status,
				email: users.email,
			})
			.from(purchases)
			.innerJoin(users, eq(users.id, purchases.userId))
			.where(eq(purchases.id, read.purchaseId))
			.limit(1)
		return (
			now !== undefined &&
			now.userId === read.userId &&
			now.email === read.email &&
			REPLAY_PURCHASE_STATUSES.some((live) => live === now.status)
		)
	}

	async function grantStillTrue(read: {
		entitlementId: string
		userId: string
		email: string | null
	}) {
		const [now] = await db
			.select({
				id: entitlements.id,
				userId: entitlements.userId,
				metadata: entitlements.metadata,
				createdAt: entitlements.createdAt,
				deletedAt: entitlements.deletedAt,
				status: purchases.status,
				email: users.email,
			})
			.from(entitlements)
			.innerJoin(purchases, eq(purchases.id, entitlements.sourceId))
			.innerJoin(users, eq(users.id, entitlements.userId))
			// A restored grant's fact id is `<row id>:<transfer id>`.
			.where(eq(entitlements.id, read.entitlementId.split(':')[0]!))
			.limit(1)
		return (
			now !== undefined &&
			now.email === read.email &&
			REPLAY_PURCHASE_STATUSES.some((live) => live === now.status) &&
			includedEntitlementFacts([now]).some(
				(fact) =>
					fact.change === 'granted' &&
					fact.entitlementId === read.entitlementId &&
					fact.userId === read.userId,
			)
		)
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
					inWindow(new Date(args.since), new Date(args.until)),
					args.purchaseIds
						? inArray(purchases.id, [...args.purchaseIds])
						: undefined,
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

		const moved = new Set(
			orders.length
				? (
						await db
							.select({ id: purchaseUserTransfer.purchaseId })
							.from(purchaseUserTransfer)
							.where(
								and(
									inArray(
										purchaseUserTransfer.purchaseId,
										orders.map((order) => order.id),
									),
									eq(purchaseUserTransfer.transferState, 'COMPLETED'),
								),
							)
					).map((row) => row.id)
				: [],
		)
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
				.map((fact) => ({
					...fact,
					email: row.email,
					purchaseId: row.sourceId,
				})),
		)
		const recorded = await readRecorded([
			...orders.map((order) => purchaseReference(order.id)),
			...grants.map((grant) => grantReference(grant.entitlementId)),
		])
		const recordedOn = (reference: string) => ({
			reference,
			recordedOn: recorded.get(reference) ?? new Map<string, string[]>(),
		})
		const grantsByPurchase = new Map<string, SweepFact[]>()
		for (const { purchaseId, ...grant } of grants) {
			if (!purchaseId) continue
			const facts = grantsByPurchase.get(purchaseId) ?? []
			facts.push({
				kind: 'grant',
				productId: grant.productId,
				stillTrue: () => grantStillTrue(grant),
				ownerUserId: grant.userId,
				email: grant.email,
				...recordedOn(grantReference(grant.entitlementId)),
				eventsFor: (contactId) => drovrEntitlementEventsFor(grant, contactId),
			})
			grantsByPurchase.set(purchaseId, facts)
		}
		return orders.flatMap((order) => {
			if (!order.userId) return []
			const { userId } = order
			const source = purchaseRecordedSourceOf(order)
			const holders =
				recorded.get(purchaseReference(order.id)) ?? new Map<string, string[]>()
			// The record the live writers would send this contact, under its own
			// key, so a repeat is a repeat. A purchase that changed hands goes out
			// as the re-home sends it.
			const recordFor = (contactId: string) => {
				const keys = holders.get(contactId) ?? []
				if (keys.includes(purchaseRecordedSemanticKey(order.id))) return {}
				if (keys.includes(purchaseRecordedBuyerSemanticKey(order.id)))
					return { buyerCopy: true }
				const asOwner =
					moved.has(order.id) ||
					keys.includes(purchaseRecordedOwnerSemanticKey(order.id, userId))
				return asOwner ? { ownerUserId: userId } : {}
			}
			return [
				{
					cursor: { createdAt: source.purchasedAt, purchaseId: order.id },
					facts: [
						{
							kind: 'purchase' as const,
							productId: order.productId,
							stillTrue: () =>
								purchaseStillTrue({
									purchaseId: order.id,
									userId: order.userId,
									email: order.email,
								}),
							ownerUserId: order.userId,
							email: order.email,
							...recordedOn(purchaseReference(order.id)),
							eventsFor: async (contactId: string) =>
								drovrPurchaseRecordedEventsFor(
									source,
									contactId,
									recordFor(contactId),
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
