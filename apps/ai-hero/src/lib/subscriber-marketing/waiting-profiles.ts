import type { db as database } from '@/db'
import {
	contactProfileVersion as version,
	contactSyncCursor as history,
} from '@/db/contact-sync-schema'
import { contactEvent as event } from '@/db/schema'
import {
	and,
	asc,
	gt,
	inArray,
	isNull,
	lt,
	max,
	ne,
	or,
	sql,
} from 'drizzle-orm'
import {
	activeContactStopsByKey,
	CONTACT_STOP_RULE_EVENT_TYPES,
	isContactStopped,
	stopSignalOfEvent,
} from './contact-stop-rule'
import { SKILLS_NEWSLETTER_CONFIRMED } from './signup-conversion-events'

type DB = typeof database
const DAY = 86_400_000
const LIMIT = 50
const prefix = 'waiting-profile:'
const timestamp = (ms: number) =>
	new Date(ms).toISOString().slice(0, 23).replace('T', ' ')

// One row per kind per contact, even for a contact with a long history.
export function evidenceQuery(db: DB, ids: string[]) {
	return db
		.select({
			contactId: sql<string>`${event.contactId}`,
			eventType: sql<string>`${event.eventType}`,
			occurredAt: max(event.occurredAt),
		})
		.from(sql`${event} force index (ContactEvent_contactId_idx)`)
		.where(
			and(
				inArray(event.contactId, ids),
				inArray(event.eventType, [
					SKILLS_NEWSLETTER_CONFIRMED,
					...CONTACT_STOP_RULE_EVENT_TYPES,
				]),
			),
		)
		.groupBy(event.contactId, event.eventType)
}

// Eight rotating daily slots of 50 rows cover a rolling seven days even
// when the cron starts late. Reserve before dispatch; a refused request
// cools down just like an accepted one, leaving room for the next page.
export async function rememberRequests(db: DB, now: string, ids: string[]) {
	if (!ids.length) return
	const slot = Math.floor(Date.parse(now) / DAY) % 8
	const watermark = timestamp(Date.parse(now))
	await db
		.insert(history)
		.values(
			ids.map((cursor, i) => ({
				name: `${prefix}${slot}:${i}`,
				cursor,
				watermark,
			})),
		)
		.onDuplicateKeyUpdate({
			set: { cursor: sql`values(${sql.identifier('cursor')})`, watermark },
		})
}

export async function findWaitingProfiles(db: DB, now: string, pageSize = 500) {
	const start = Date.parse(now)
	const recent = await db
		.select({
			id: history.cursor,
			today: sql<number>`${history.watermark} >= ${timestamp(Math.floor(start / DAY) * DAY)}`,
		})
		.from(history)
		.where(
			and(
				sql`${history.name} like ${prefix + '%'}`,
				gt(history.watermark, timestamp(start - 7 * DAY)),
			),
		)
	const cooling = new Set(recent.map((row) => row.id))
	const reserved = recent.some((row) => Number(row.today) === 1)
	let count = 0
	let newCount = 0
	const fresh: string[] = []
	const older: string[] = []
	let after: string | undefined
	const oldest: { contactId: string; since: number }[] = []
	for (;;) {
		const rows = await db
			.select({
				contactId: version.contactId,
				since: sql<number>`unix_timestamp(${version.updatedAt})`,
			})
			.from(version)
			.where(
				and(
					after ? gt(version.contactId, after) : undefined,
					lt(version.updatedAt, timestamp(start - DAY)),
					or(
						isNull(version.acknowledgedVersion),
						ne(version.profileVersion, version.acknowledgedVersion),
					),
				),
			)
			.orderBy(asc(version.contactId))
			.limit(pageSize)
		if (!rows.length) break
		const events = await evidenceQuery(
			db,
			rows.map((row) => row.contactId),
		)
		const confirmed = new Set(
			events
				.filter((row) => row.eventType === SKILLS_NEWSLETTER_CONFIRMED)
				.map((row) => row.contactId),
		)
		const stops = activeContactStopsByKey(
			events.map((row) => ({
				key: row.contactId,
				signal: row.occurredAt
					? stopSignalOfEvent({ ...row, occurredAt: row.occurredAt })
					: undefined,
			})),
		)
		for (const row of rows) {
			const active = stops.get(row.contactId)
			if (!confirmed.has(row.contactId) || (active && isContactStopped(active)))
				continue
			count++
			// A two-day alert window tolerates a missed run. Cooling down
			// affects dispatch only, never the count or the diagnostic sample.
			const isNew = row.since >= (start - 3 * DAY) / 1000
			if (isNew) newCount++
			const sample = isNew ? fresh : older
			if (sample.length < 20) sample.push(row.contactId)
			if (!reserved && !cooling.has(row.contactId)) oldest.push(row)
		}
		oldest.sort((a, b) => a.since - b.since)
		oldest.splice(LIMIT)
		if (rows.length < pageSize) break
		after = rows.at(-1)?.contactId
	}
	const level = newCount ? ('error' as const) : ('info' as const)
	return {
		count,
		newCount,
		level,
		contactIds: [...fresh, ...older].slice(0, 20),
		ids: oldest.map((row) => row.contactId),
	}
}
