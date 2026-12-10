/**
 * Counts only; dry run unless --apply. Run from apps/ai-hero with an approved
 * DATABASE_URL. Apply also needs REPLAY_BACKFILL_TARGET=primary and the
 * authority ingest URL and API key.
 *   pnpm exec tsx scripts/replay-missing-contact-purchases.ts [--apply] [--batch-size=25]
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/mysql-core'
import type { RowDataPacket } from 'mysql2'

import type { DbExecutor } from '../src/db/client'
import {
	contact,
	contactEvent,
	contactLink,
	providerIdentity,
	purchases,
	users,
} from '../src/db/schema'
import { isSyntheticPrincipalId } from '../src/lib/synthetic-principal'
import { REPLAY_PURCHASE_STATUSES } from '../src/lib/subscriber-marketing/contact-ownership-statuses'
import {
	pacedPurchaseReplay,
	parsePurchaseReplayArgs,
} from '../src/scripts/paced-purchase-replay'

let apply = false
const counts = {
	candidatePurchases: 0,
	replayedPurchases: 0,
	noLongerEligible: 0,
	errors: 0,
}
let closeDatabasePool: (() => Promise<unknown>) | undefined

const contacts = { id: contact.id, createdAt: contact.createdAt }
const otherUser = alias(users, 'otherUser')
const normalizedUserEmail = sql`LOWER(TRIM(${users.email}))`
type Contact = { id: string; createdAt: Date }

async function contactsOf(db: DbExecutor, userIds: string[]) {
	const verifiedIdentity = db
		.select({ id: providerIdentity.id })
		.from(providerIdentity)
		.innerJoin(otherUser, eq(otherUser.id, providerIdentity.externalId))
		.where(
			and(
				eq(providerIdentity.provider, 'ai-hero'),
				eq(providerIdentity.contactId, contact.id),
			),
		)
	const [direct, linked, identities, addresses] = await Promise.all([
		db
			.select({ userId: contact.userId, ...contacts })
			.from(contact)
			.where(inArray(contact.userId, userIds)),
		db
			.select({ userId: contactLink.userId, ...contacts })
			.from(contactLink)
			.innerJoin(contact, eq(contact.id, contactLink.contactId))
			.where(inArray(contactLink.userId, userIds)),
		db
			.select({ userId: providerIdentity.externalId, ...contacts })
			.from(providerIdentity)
			.innerJoin(contact, eq(contact.id, providerIdentity.contactId))
			.where(
				and(
					eq(providerIdentity.provider, 'ai-hero'),
					inArray(providerIdentity.externalId, userIds),
				),
			),
		// Like live birth replay, an address is evidence only when the contact
		// has no user link and exactly one account owns the normalized address.
		db
			.select({ userId: users.id, ...contacts })
			.from(users)
			.innerJoin(contact, eq(contact.email, normalizedUserEmail))
			.where(
				and(
					inArray(users.id, userIds),
					isNull(contact.userId),
					sql`${normalizedUserEmail} <> ''`,
					sql`CAST(LOWER(TRIM(${contact.email})) AS BINARY) = CAST(${normalizedUserEmail} AS BINARY)`,
					sql`NOT EXISTS (SELECT 1 FROM ${contactLink} WHERE ${contactLink.contactId} = ${contact.id})`,
					sql`NOT EXISTS (${verifiedIdentity})`,
					sql`NOT EXISTS (${db
						.select({ id: otherUser.id })
						.from(otherUser)
						.where(
							and(
								eq(otherUser.email, normalizedUserEmail),
								sql`CAST(LOWER(TRIM(${otherUser.email})) AS BINARY) = CAST(${normalizedUserEmail} AS BINARY)`,
								sql`${otherUser.id} <> ${users.id}`,
							),
						)})`,
				),
			),
	])
	const byUser = new Map<string, Map<string, Contact>>()
	for (const { id, userId, createdAt } of [
		...direct,
		...linked,
		...identities,
		...addresses,
	]) {
		if (!userId || isSyntheticPrincipalId(id)) continue
		let matches = byUser.get(userId)
		if (!matches) byUser.set(userId, (matches = new Map()))
		matches.set(id, { id, createdAt })
	}
	return byUser
}

async function main() {
	const options = parsePurchaseReplayArgs(process.argv.slice(2))
	apply = options.apply
	const target = process.env.REPLAY_BACKFILL_TARGET ?? 'replica'
	if (target !== (apply ? 'primary' : 'replica')) {
		throw new Error('Backfill target does not match the requested mode')
	}
	const ingestUrl = process.env.DROVR_SHADOW_INGEST_URL
	const apiKey = process.env.DROVR_API_KEY_ORG_AIHERO
	const config = ingestUrl && apiKey ? { ingestUrl, apiKey } : undefined
	if (apply && !config) throw new Error('Missing drovr configuration')
	const database = await import('../src/db/client')
	const { db } = database
	closeDatabasePool = database.closeDatabasePool
	// Fail closed if the endpoint cannot prove its server mode. This is
	// intentionally stricter than checking for read-only credentials alone.
	const connection = await database.acquireDatabaseConnection()
	try {
		const [rows] = await connection.query<
			(RowDataPacket & { readOnly: number; superReadOnly: number })[]
		>(
			'SELECT @@global.read_only AS readOnly, @@global.super_read_only AS superReadOnly',
		)
		const role = apply ? 0 : 1
		if (rows[0]?.readOnly !== role || rows[0].superReadOnly !== role) {
			throw new Error(
				'Database server mode does not match the requested backfill target',
			)
		}
	} finally {
		connection.release()
	}
	const sender =
		apply && config
			? await (async () => {
					const [
						{ replayStoredContactOwnership },
						{ deliverDrovrShadowEvent },
					] = await Promise.all([
						import('../src/lib/subscriber-marketing/contact-ownership-replay-live'),
						import('../src/lib/subscriber-marketing/drovr-shadow-emitter'),
					])
					const post = pacedPurchaseReplay(
						(event) =>
							deliverDrovrShadowEvent({ event, config, clampAt: Date.now() }),
						options.batchSize,
					)
					return (contactId: string, purchaseId: string) =>
						replayStoredContactOwnership({
							database: db,
							contactId,
							config,
							clampAt: Date.now(),
							purchaseIds: [purchaseId],
							post,
						})
				})()
			: undefined
	let cursor = ''
	for (;;) {
		// Keyset-page purchases, then use indexed joins from those user ids.
		// Do not run a full Contact scan for every purchase.
		const page = await db
			.select({ id: purchases.id, userId: purchases.userId })
			.from(purchases)
			.where(
				and(
					gt(purchases.id, cursor),
					inArray(purchases.status, [...REPLAY_PURCHASE_STATUSES]),
					isNotNull(purchases.userId),
				),
			)
			.orderBy(asc(purchases.id))
			.limit(250)
		const last = page.at(-1)
		if (!last) return
		cursor = last.id
		const userIds = [
			...new Set(page.flatMap(({ userId }) => (userId ? [userId] : []))),
		]
		if (!userIds.length) continue
		const byUser = await contactsOf(db, userIds)
		const candidates = page.flatMap(({ id, userId }) => {
			const contacts = userId ? byUser.get(userId) : undefined
			return contacts
				? [{ id, contacts, reference: `ai-hero:purchase:${id}` }]
				: []
		})
		if (!candidates.length) continue
		// An event on any linked sibling is evidence. providerReference is the
		// same for canonical and :buyer keys and has an event-type index.
		const recorded = await db
			.select({
				reference: contactEvent.providerReference,
				contactId: contactEvent.contactId,
			})
			.from(contactEvent)
			.where(
				and(
					eq(contactEvent.eventType, 'purchase.recorded'),
					inArray(
						contactEvent.providerReference,
						candidates.map(({ reference }) => reference),
					),
				),
			)
		const recordedByPurchase = new Map<string, string[]>()
		for (const item of recorded) {
			const ids = recordedByPurchase.get(item.reference) ?? []
			ids.push(item.contactId)
			recordedByPurchase.set(item.reference, ids)
		}
		for (const candidate of candidates) {
			const recordedIds = recordedByPurchase.get(candidate.reference) ?? []
			if (recordedIds.some((id) => candidate.contacts.has(id))) continue
			const target = [...candidate.contacts.values()].sort(
				(a, b) =>
					b.createdAt.getTime() - a.createdAt.getTime() ||
					a.id.localeCompare(b.id),
			)[0]
			if (!target) continue
			counts.candidatePurchases++
			if (sender) {
				const replayed = await sender(target.id, candidate.id)
				if (replayed) counts.replayedPurchases++
				else counts.noLongerEligible++
			}
		}
	}
}

main()
	.catch(() => {
		counts.errors++
		process.exitCode = 1
	})
	.finally(async () => {
		await closeDatabasePool?.().catch(() => {
			counts.errors++
			process.exitCode = 1
		})
		console.log(JSON.stringify({ apply: Number(apply), ...counts }))
	})
