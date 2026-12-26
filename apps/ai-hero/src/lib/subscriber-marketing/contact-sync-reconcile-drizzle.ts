import {
	contactSyncCursor,
	valuePathLinkAnchor,
} from '@/db/contact-sync-schema'
import { contactEvent } from '@/db/schema'
import { isMysqlDuplicateEntryError } from '@/lib/mysql-primary-key-retry'
import {
	and,
	asc,
	eq,
	gt,
	gte,
	isNull,
	lt,
	lte,
	min,
	ne,
	or,
	sql,
} from 'drizzle-orm'

import { DROVR_SUPPRESSION_SOURCE_PREFIX } from './drovr-suppression-pull'
import { SKILLS_NEWSLETTER_CONFIRMED } from './signup-conversion-events'

import { VALUE_PATH_LINK_REISSUE_EVERY_DAYS } from './value-path-link-anchor'
import {
	linkRotationRanges,
	type ContactSyncLateCursor,
	type ContactSyncReconcilePorts,
	type ScannedContactEvent,
} from './contact-sync-reconcile'

const ROTATION_STEP_MS =
	VALUE_PATH_LINK_REISSUE_EVERY_DAYS * 24 * 60 * 60 * 1000

/**
 * The loop guard (2026-11-08): a stop the drovr suppression pull wrote came
 * from drovr, so pushing it back is pure echo (the 02:15Z sweep sent ~1,580
 * contacts round). Such rows are not changes for this reconcile: no profile
 * push, no stop re-send. Matched on the source keyword the pull writes
 * (`source-drovr-suppression:<reason>`), wherever it sits in the keywords.
 * JSON_SEARCH answers NULL for no match, so `IS NOT NULL` keeps every other
 * row, including ones with no keywords at all. The pattern is a constant,
 * so it is inlined and the query's parameters do not move.
 */
const DROVR_SUPPRESSION_KEYWORD = sql.raw(
	`'source-${DROVR_SUPPRESSION_SOURCE_PREFIX}%'`,
)
export const notDrovrSuppressionEcho = sql`not (${contactEvent.eventType} in ('contact.unsubscribed', 'contact.bounced', 'contact.complained') and json_search(${contactEvent.payloadSummary}, 'one', ${DROVR_SUPPRESSION_KEYWORD}, null, '$.keywords') is not null)`

/** The one stream this reconcile covers: drovr's contact directory. */
export const CONTACT_SYNC_CURSOR_NAME = 'contact-directory'

/**
 * The late drain's cursor: a second row, so no schema change. `cursor`
 * holds the ContactSyncLateCursor as JSON,
 * `{"after":{"createdAt":"<iso>","id":"<ContactEvent.id>"},"failing":{"contactId":"<id>","runs":2}}`,
 * either key optional; '' is no cursor. watermark and heartbeatAt stay NULL.
 */
export const CONTACT_SYNC_LATE_CURSOR_NAME = `${CONTACT_SYNC_CURSOR_NAME}:late`

export type ContactSyncStore = Pick<
	ContactSyncReconcilePorts,
	'readWatermark' | 'scanChanges' | 'rotatedContacts'
> & {
	writeWatermark(watermark: string, heartbeatAt: string): Promise<void>
	readLateCursor(): Promise<ContactSyncLateCursor | undefined>
	writeLateCursor(cursor: ContactSyncLateCursor | undefined): Promise<void>
}

type Database = {
	select: (fields: unknown) => {
		from: (table: unknown) => {
			where: (clause: unknown) => {
				limit: (n: number) => Promise<unknown[]>
				orderBy: (...order: unknown[]) => {
					limit: (n: number) => Promise<unknown[]>
				}
				groupBy: (...columns: unknown[]) => {
					orderBy: (...order: unknown[]) => Promise<unknown[]> & {
						limit: (n: number) => Promise<unknown[]>
					}
				}
			}
		}
	}
	insert: (table: unknown) => { values: (values: unknown) => Promise<unknown> }
	update: (table: unknown) => {
		set: (values: unknown) => { where: (clause: unknown) => Promise<unknown> }
	}
}

/**
 * The reconcile's reads and its cursor write, on MySQL. The scan rides
 * ContactEvent_occurredAt_idx (every event type, so no list can drift);
 * rotation rides ValuePathLinkAnchor_issuedAt_idx (DR #39).
 */
export function createDrizzleContactSyncStore(
	// The same shape the capture repository takes; this module only uses
	// select/insert/update.
	database: unknown,
): ContactSyncStore {
	const db = database as Database
	const byName = eq(contactSyncCursor.name, CONTACT_SYNC_CURSOR_NAME)
	const byLateName = eq(contactSyncCursor.name, CONTACT_SYNC_LATE_CURSOR_NAME)
	return {
		async readWatermark() {
			const rows = (await db
				.select({ watermark: contactSyncCursor.watermark })
				.from(contactSyncCursor)
				.where(byName)
				.limit(1)) as { watermark: string | null }[]
			const watermark = rows[0]?.watermark
			return watermark ? isoOf(watermark) : undefined
		},
		async scanChanges({ after, through, limit, writtenAfter, lateCursor }) {
			const past = lateCursor?.after
			const pastAt = past ? new Date(past.createdAt) : undefined
			const rows = (await db
				.select({
					id: contactEvent.id,
					contactId: contactEvent.contactId,
					eventType: contactEvent.eventType,
					occurredAt: contactEvent.occurredAt,
					createdAt: contactEvent.createdAt,
				})
				.from(contactEvent)
				.where(
					and(
						gt(contactEvent.occurredAt, new Date(after)),
						lte(contactEvent.occurredAt, new Date(through)),
						// Late writes only: the occurredAt range keeps the index;
						// createdAt narrows it to rows the last run could not see.
						// createdAt is whole seconds, so the watermark's own second
						// counts too (a repeat re-sends the same version and key).
						writtenAfter
							? gte(
									contactEvent.createdAt,
									new Date(Math.floor(Date.parse(writtenAfter) / 1000) * 1000),
								)
							: undefined,
						// Past the late cursor, in (createdAt, id) order: rows already
						// drained never leave the server again. Same occurredAt range
						// and index as the createdAt filter above.
						past && pastAt
							? or(
									gt(contactEvent.createdAt, pastAt),
									and(
										eq(contactEvent.createdAt, pastAt),
										gt(contactEvent.id, past.id),
									),
								)
							: undefined,
						// This reporting fact must not schedule a directory write, even as a late row.
						ne(contactEvent.eventType, SKILLS_NEWSLETTER_CONFIRMED),
						notDrovrSuppressionEcho,
					),
				)
				.orderBy(
					...(lateCursor
						? [asc(contactEvent.createdAt), asc(contactEvent.id)]
						: [asc(contactEvent.occurredAt), asc(contactEvent.id)]),
				)
				.limit(limit + 1)) as {
				id: string
				contactId: string
				eventType: string
				occurredAt: Date | string
				createdAt: Date | string
			}[]
			return rows.map(
				(row): ScannedContactEvent => ({
					id: row.id,
					contactId: row.contactId,
					eventType: row.eventType,
					occurredAt: isoOf(row.occurredAt),
					...(lateCursor ? { createdAt: isoOf(row.createdAt) } : {}),
				}),
			)
		},
		async rotatedContacts({ after, through, limit }) {
			// As many 90-day steps as the oldest anchor needs: no fixed cap.
			const [oldest] = (await db
				.select({ firstIssue: min(valuePathLinkAnchor.issuedAt) })
				.from(valuePathLinkAnchor)
				.where(lte(valuePathLinkAnchor.issuedAt, sqlTimestamp(through)))
				.limit(1)) as { firstIssue: string | null }[]
			if (!oldest?.firstIssue) return []
			const stepCount = Math.ceil(
				(Date.parse(through) - Date.parse(isoOf(oldest.firstIssue))) /
					ROTATION_STEP_MS,
			)
			if (stepCount < 1) return []
			// Earliest step per contact, across the ranges, in time order. An
			// overflowing range is re-read through its boundary instant with no
			// limit, so a tie (a batch issued at one instant) comes back whole:
			// cutting inside one would keep the reconcile from ever advancing.
			const steps = new Map<string, number>()
			const firstIssues = (
				range: { after: string; through: string },
				cap?: number,
			) => {
				const query = db
					.select({
						contactId: valuePathLinkAnchor.contactId,
						firstIssue: min(valuePathLinkAnchor.issuedAt),
					})
					.from(valuePathLinkAnchor)
					.where(
						and(
							gt(valuePathLinkAnchor.issuedAt, sqlTimestamp(range.after)),
							lte(valuePathLinkAnchor.issuedAt, sqlTimestamp(range.through)),
						),
					)
					.groupBy(valuePathLinkAnchor.contactId)
					.orderBy(min(valuePathLinkAnchor.issuedAt))
				return (cap === undefined ? query : query.limit(cap)) as Promise<
					{ contactId: string; firstIssue: string }[]
				>
			}
			for (const [index, range] of linkRotationRanges(
				{ after, through },
				stepCount,
			).entries()) {
				const stepMs = (index + 1) * ROTATION_STEP_MS
				let rows = await firstIssues(range, limit + 1)
				if (rows.length > limit) {
					const boundary = isoOf(rows[limit]!.firstIssue)
					rows = await firstIssues({ after: range.after, through: boundary })
				}
				for (const row of rows) {
					const at = Date.parse(isoOf(row.firstIssue)) + stepMs
					const known = steps.get(row.contactId)
					if (known === undefined || at < known) steps.set(row.contactId, at)
				}
			}
			const ordered = [...steps].sort((left, right) => left[1] - right[1])
			// At most limit + 1, extended to the end of a tie at the boundary.
			let end = Math.min(ordered.length, limit + 1)
			while (end < ordered.length && ordered[end]![1] === ordered[end - 1]![1])
				end += 1
			return ordered
				.slice(0, end)
				.map(([contactId, at]) => ({
					contactId,
					at: new Date(at).toISOString(),
				}))
		},
		async writeWatermark(watermark, heartbeatAt) {
			const values = {
				cursor: watermark,
				watermark: sqlTimestamp(watermark),
				heartbeatAt: sqlTimestamp(heartbeatAt),
			}
			try {
				await db
					.insert(contactSyncCursor)
					.values({ name: CONTACT_SYNC_CURSOR_NAME, ...values })
				return
			} catch (error) {
				if (!isMysqlDuplicateEntryError(error)) throw error
			}
			// Forward only: a slower, older run never moves the cursor back.
			await db
				.update(contactSyncCursor)
				.set(values)
				.where(
					and(
						byName,
						or(
							isNull(contactSyncCursor.watermark),
							lt(contactSyncCursor.watermark, values.watermark),
						),
					),
				)
		},
		async readLateCursor() {
			const rows = (await db
				.select({ cursor: contactSyncCursor.cursor })
				.from(contactSyncCursor)
				.where(byLateName)
				.limit(1)) as { cursor: string }[]
			return decodeLateCursor(rows[0]?.cursor)
		},
		// One run at a time (the function's concurrency), so a plain upsert.
		async writeLateCursor(cursor) {
			if (!cursor) {
				await db.update(contactSyncCursor).set({ cursor: '' }).where(byLateName)
				return
			}
			const value = JSON.stringify(cursor)
			try {
				await db
					.insert(contactSyncCursor)
					.values({ name: CONTACT_SYNC_LATE_CURSOR_NAME, cursor: value })
				return
			} catch (error) {
				if (!isMysqlDuplicateEntryError(error)) throw error
			}
			await db
				.update(contactSyncCursor)
				.set({ cursor: value })
				.where(byLateName)
		},
	}
}

/**
 * A blank or unreadable cursor is no cursor: the drain starts over, which
 * only re-syncs contacts.
 */
export function decodeLateCursor(
	value: string | null | undefined,
): ContactSyncLateCursor | undefined {
	if (!value) return undefined
	try {
		const parsed = JSON.parse(value) as ContactSyncLateCursor
		const after =
			typeof parsed.after?.createdAt === 'string' &&
			typeof parsed.after.id === 'string'
				? { createdAt: parsed.after.createdAt, id: parsed.after.id }
				: undefined
		const failing =
			typeof parsed.failing?.contactId === 'string' &&
			typeof parsed.failing.runs === 'number'
				? { contactId: parsed.failing.contactId, runs: parsed.failing.runs }
				: undefined
		if (!after && !failing) return undefined
		return { ...(after ? { after } : {}), ...(failing ? { failing } : {}) }
	} catch {
		return undefined
	}
}

/** MySQL timestamp(3) in UTC: 'YYYY-MM-DD HH:MM:SS.mmm'. */
function sqlTimestamp(iso: string): string {
	return new Date(iso).toISOString().slice(0, 23).replace('T', ' ')
}

function isoOf(value: string | Date): string {
	if (value instanceof Date) return value.toISOString()
	return /(Z|[+-]\d{2}:?\d{2})$/.test(value)
		? new Date(value).toISOString()
		: new Date(`${value.replace(' ', 'T')}Z`).toISOString()
}
