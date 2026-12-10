import type { DbExecutor } from '@/db/client'
import { contactProfileVersion } from '@/db/contact-sync-schema'
import {
	contact,
	contactEvent,
	contactLink,
	coupon,
	entitlements,
	providerIdentity,
	purchases,
	users,
} from '@/db/schema'
import { isSyntheticPrincipalId } from '@/lib/synthetic-principal'
import {
	and,
	asc,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	or,
	sql,
} from 'drizzle-orm'

import { includedEntitlementFacts } from '../included-product-entitlement-events'
import {
	beforeDrovrBirths,
	replayContactOwnership,
	type OwnershipReplayPorts,
} from './contact-ownership-replay'
import { REPLAY_PURCHASE_STATUSES } from './contact-ownership-statuses'
import {
	deliverDrovrShadowEvent,
	type DrovrDeliveryConfig,
} from './drovr-shadow-emitter'
import {
	evergreenCouponIdOf,
	readEvergreenOfferCoupon,
} from './evergreen-offer-purchase'
import type { PurchaseRecordedSource } from './lifecycle-contact-events'
import { withMysqlPrimaryKeyRetry } from '../mysql-primary-key-retry'

export async function replayStoredContactOwnership(args: {
	database: DbExecutor
	contactId: string
	config: DrovrDeliveryConfig
	clampAt: number
	purchaseIds?: readonly string[]
	post?: OwnershipReplayPorts['post']
}): Promise<number> {
	if (isSyntheticPrincipalId(args.contactId)) return 0
	const { database, contactId, config, clampAt } = args
	return replayContactOwnership(contactId, {
		async read() {
			config.signal?.throwIfAborted()
			const [person] = await database
				.select({ userId: contact.userId, email: contact.email })
				.from(contact)
				.where(eq(contact.id, contactId))
				.limit(1)
			if (!person) return { purchases: [], entitlements: [] }
			const [links, userIdentities] = await Promise.all([
				database
					.select({ userId: contactLink.userId })
					.from(contactLink)
					.where(eq(contactLink.contactId, contactId)),
				database
					.select({ userId: users.id })
					.from(providerIdentity)
					.innerJoin(users, eq(users.id, providerIdentity.externalId))
					.where(
						and(
							eq(providerIdentity.contactId, contactId),
							eq(providerIdentity.provider, 'ai-hero'),
						),
					),
			])
			const userIds = new Set(
				[...links, ...userIdentities].map(({ userId }) => userId),
			)
			if (person.userId) userIds.add(person.userId)
			// The Kit and DOI signup roads can be email-only. Mirror the lifecycle
			// writer's exact normalized address lookup, not contact equivalence
			// (which also collapses plus aliases). Never override a user link.
			const email = person.email?.trim().toLowerCase()
			if (!userIds.size && email) {
				const matches = await database
					.select({ id: users.id })
					.from(users)
					.where(
						and(
							eq(users.email, email),
							sql`CAST(LOWER(TRIM(${users.email})) AS BINARY) = CAST(${email} AS BINARY)`,
						),
					)
					.limit(2)
				if (matches.length === 1 && matches[0]) userIds.add(matches[0].id)
			}
			if (!userIds.size) return { purchases: [], entitlements: [] }
			const now = new Date()
			const ids = [...userIds]
			const [orders, grants] = await Promise.all([
				database
					.select()
					.from(purchases)
					.where(
						and(
							inArray(purchases.userId, ids),
							inArray(purchases.status, [...REPLAY_PURCHASE_STATUSES]),
							args.purchaseIds
								? inArray(purchases.id, [...args.purchaseIds])
								: undefined,
						),
					),
				args.purchaseIds
					? []
					: database
							.select()
							.from(entitlements)
							.where(
								and(
									inArray(entitlements.userId, ids),
									isNull(entitlements.deletedAt),
									or(
										isNull(entitlements.expiresAt),
										gt(entitlements.expiresAt, now),
									),
								),
							),
			])
			const facts: PurchaseRecordedSource[] = []
			for (const order of orders) {
				// Keep the normal purchase writer's canonical key reserved for
				// the redeemed offer contact, even if capture and birth race.
				const couponId = evergreenCouponIdOf(order)
				const [couponRow] = couponId
					? await database
							.select()
							.from(coupon)
							.where(eq(coupon.id, couponId))
							.limit(1)
					: []
				const offer = couponId
					? readEvergreenOfferCoupon(couponId, couponRow ?? null)
					: undefined
				facts.push({
					purchaseId: order.id,
					productId: order.productId,
					status: order.status,
					totalAmount: String(order.totalAmount),
					purchasedAt: order.createdAt.toISOString(),
					...(offer?.status === 'redeemed'
						? { evergreenOffer: offer.redemption }
						: {}),
				})
			}
			return {
				purchases: facts,
				entitlements: includedEntitlementFacts(grants, now.toISOString()),
			}
		},
		post: (event) => {
			config.signal?.throwIfAborted()
			return args.post
				? args.post(event)
				: deliverDrovrShadowEvent({ event, config, clampAt })
		},
		async deliveredKeys(id, keys) {
			const rows = await database
				.select({ key: contactEvent.semanticIdempotencyKey })
				.from(contactEvent)
				.where(
					and(
						inArray(contactEvent.semanticIdempotencyKey, keys),
						eq(contactEvent.contactId, id),
						sql`JSON_UNQUOTE(JSON_EXTRACT(${contactEvent.identityEvidence}, '$.ownershipReplayDelivered')) = '1'`,
					),
				)
			return new Set(rows.map(({ key }) => key))
		},
		async record(id, fact) {
			config.signal?.throwIfAborted()
			const key = eq(
				contactEvent.semanticIdempotencyKey,
				fact.semanticIdempotencyKey,
			)
			const [existing] = await database
				.select({ contactId: contactEvent.contactId })
				.from(contactEvent)
				.where(key)
				.limit(1)
			if (existing) {
				if (existing.contactId === id)
					await database
						.update(contactEvent)
						.set({
							identityEvidence: sql`JSON_SET(${contactEvent.identityEvidence}, '$.ownershipReplayDelivered', 1)`,
						})
						.where(and(key, eq(contactEvent.contactId, id)))
				return
			}
			let [identity] = await database
				.select({ id: providerIdentity.id })
				.from(providerIdentity)
				.where(eq(providerIdentity.contactId, id))
				.orderBy(asc(providerIdentity.id))
				.limit(1)
			if (!identity) {
				// Bare Contact creation has no provider identity; use the same
				// contact-id fallback as the existing lifecycle writer.
				await withMysqlPrimaryKeyRetry(() =>
					database
						.insert(providerIdentity)
						.values({
							contactId: id,
							provider: 'ai-hero',
							externalId: id,
							evidence: fact.identityEvidence,
						})
						.onDuplicateKeyUpdate({ set: { id: sql`${providerIdentity.id}` } }),
				)
				;[identity] = await database
					.select({ id: providerIdentity.id })
					.from(providerIdentity)
					.where(
						and(
							eq(providerIdentity.contactId, id),
							eq(providerIdentity.provider, 'ai-hero'),
							eq(providerIdentity.externalId, id),
						),
					)
					.limit(1)
			}
			if (!identity)
				throw new Error('No provider identity for contact ownership replay')
			await database
				.insert(contactEvent)
				.values({
					...fact,
					contactId: id,
					providerIdentityId: identity.id,
					occurredAt: new Date(fact.occurredAt),
					identityEvidence: {
						...fact.identityEvidence,
						ownershipReplayDelivered: 1,
						ownershipReplayCreated: 1,
					},
				})
				.onDuplicateKeyUpdate({
					set: {
						// If live capture won since the read, acknowledge its row
						// without claiming replay created it or touching another owner.
						identityEvidence: sql`IF(
							${contactEvent.contactId} = ${id} AND ${contactEvent.semanticIdempotencyKey} = ${fact.semanticIdempotencyKey},
							JSON_SET(${contactEvent.identityEvidence}, '$.ownershipReplayDelivered', 1),
							${contactEvent.identityEvidence})`,
					},
				})
		},
	})
}

export async function replayLiveContactOwnership(
	contactId: string,
	config: DrovrDeliveryConfig,
	clampAt: number,
) {
	const { db } = await import('@/db/client')
	return replayStoredContactOwnership({
		database: db,
		contactId,
		config,
		clampAt,
	})
}

export const replayBeforeDrovrBirths = beforeDrovrBirths(
	replayLiveContactOwnership,
	async (contacts) => {
		const { db } = await import('@/db/client')
		const rows = await db
			.select({ id: contactProfileVersion.contactId })
			.from(contactProfileVersion)
			.where(
				and(
					inArray(contactProfileVersion.contactId, contacts),
					isNotNull(contactProfileVersion.acknowledgedVersion),
				),
			)
		return new Set(rows.map(({ id }) => id))
	},
)
