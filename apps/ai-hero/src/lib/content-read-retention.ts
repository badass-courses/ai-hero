import { db } from '@/db'
import { contentRead } from '@/db/schema'
import { and, asc, count, gte, inArray, isNull, lt } from 'drizzle-orm'

export const ANONYMOUS_CONTENT_READ_RETENTION_DAYS = 14

export type AnonymousContentReadRetentionResult = {
	mode: 'dry-run' | 'write'
	retentionDays: number
	cutoff: string
	candidateCount: number
	deletedCount: number
}

export async function previewExpiredAnonymousContentReads(args?: {
	retentionDays?: number
	now?: Date
}): Promise<AnonymousContentReadRetentionResult> {
	const { retentionDays, cutoff } = getRetentionCutoff(args)
	const rows = await db
		.select({ count: count() })
		.from(contentRead)
		.where(expiredAnonymousContentReadWhere(cutoff))
	return {
		mode: 'dry-run',
		retentionDays,
		cutoff: cutoff.toISOString(),
		candidateCount: Number(rows[0]?.count ?? 0),
		deletedCount: 0,
	}
}

export const CONTENT_READ_RETENTION_BATCH_SIZE = 1000
/**
 * Rows per DELETE statement. A statement keeps its locks until it ends, and
 * new reads are saved to the same table all the time, so a batch is removed in
 * several short statements instead of one long one.
 */
export const CONTENT_READ_RETENTION_DELETE_SIZE = 100
/** Gap between two statements, so waiting saves get their turn. */
export const CONTENT_READ_RETENTION_DELETE_PAUSE_MS = 100
export const CONTENT_READ_RETENTION_MAX_BATCHES = 200
export const CONTENT_READ_RETENTION_LOOKBACK_DAYS = 7

/**
 * Daily runs revisit seven days before the cutoff. Sunday UTC runs scan from
 * the beginning so outages and late-arriving rows cannot age out of reach.
 * Derive the run date from the cutoff so retries reuse the same window.
 */
export function getContentReadRetentionStart(
	cutoff: Date,
	retentionDays = ANONYMOUS_CONTENT_READ_RETENTION_DAYS,
): Date | undefined {
	const runDate = new Date(cutoff)
	runDate.setUTCDate(runDate.getUTCDate() + retentionDays)
	if (runDate.getUTCDay() === 0) return undefined

	const after = new Date(cutoff)
	after.setUTCDate(after.getUTCDate() - CONTENT_READ_RETENTION_LOOKBACK_DAYS)
	return after
}

export type ContentReadRetentionBatchResult = {
	selectedCount: number
	deletedCount: number
	/** Max `occurredAt` among the selected rows (ISO), null on an empty batch. */
	lastOccurredAt: string | null
}

/**
 * Deletes at most one bounded batch of expired anonymous rows. The range key is
 * the indexed `occurredAt` column; `createdAt < cutoff` stays on the delete so
 * the removed rows are a subset of the full-table predicate.
 */
export async function deleteExpiredAnonymousContentReadBatch(args: {
	cutoff: Date
	batchSize?: number
	/** Cursor: only consider rows with `occurredAt >= after`. */
	after?: Date
}): Promise<ContentReadRetentionBatchResult> {
	const batchSize = args.batchSize ?? CONTENT_READ_RETENTION_BATCH_SIZE
	const rows = await db
		.select({ id: contentRead.id, occurredAt: contentRead.occurredAt })
		.from(contentRead)
		.where(
			and(
				expiredAnonymousContentReadWhere(args.cutoff),
				lt(contentRead.occurredAt, args.cutoff),
				args.after ? gte(contentRead.occurredAt, args.after) : undefined,
			),
		)
		.orderBy(asc(contentRead.occurredAt))
		.limit(batchSize)
	if (rows.length === 0) {
		return { selectedCount: 0, deletedCount: 0, lastOccurredAt: null }
	}
	const lastOccurredAt = new Date(
		Math.max(...rows.map((row) => new Date(row.occurredAt).getTime())),
	).toISOString()

	const ids = rows.map((row) => row.id)
	let deletedCount = 0
	for (
		let start = 0;
		start < ids.length;
		start += CONTENT_READ_RETENTION_DELETE_SIZE
	) {
		if (start > 0) {
			await new Promise((resolve) =>
				setTimeout(resolve, CONTENT_READ_RETENTION_DELETE_PAUSE_MS),
			)
		}
		const result = await db
			.delete(contentRead)
			.where(
				and(
					inArray(
						contentRead.id,
						ids.slice(start, start + CONTENT_READ_RETENTION_DELETE_SIZE),
					),
					expiredAnonymousContentReadWhere(args.cutoff),
				),
			)
		deletedCount += Number(result.rowsAffected ?? 0)
	}
	return { selectedCount: rows.length, deletedCount, lastOccurredAt }
}

export function getContentReadRetentionCutoff(args?: {
	retentionDays?: number
	now?: Date
}) {
	return getRetentionCutoff(args)
}

export async function deleteExpiredAnonymousContentReads(args?: {
	retentionDays?: number
	now?: Date
	batchSize?: number
	maxBatches?: number
}): Promise<AnonymousContentReadRetentionResult> {
	const { retentionDays, cutoff } = getRetentionCutoff(args)
	const batchSize = args?.batchSize ?? CONTENT_READ_RETENTION_BATCH_SIZE
	const maxBatches = args?.maxBatches ?? CONTENT_READ_RETENTION_MAX_BATCHES
	let deletedCount = 0
	let after = getContentReadRetentionStart(cutoff, retentionDays)
	for (let batch = 0; batch < maxBatches; batch++) {
		const result = await deleteExpiredAnonymousContentReadBatch({
			cutoff,
			batchSize,
			after,
		})
		deletedCount += result.deletedCount
		if (result.lastOccurredAt) after = new Date(result.lastOccurredAt)
		if (result.selectedCount < batchSize) break
	}

	return {
		mode: 'write',
		retentionDays,
		cutoff: cutoff.toISOString(),
		candidateCount: deletedCount,
		deletedCount,
	}
}

function getRetentionCutoff(args?: { retentionDays?: number; now?: Date }) {
	const retentionDays =
		args?.retentionDays ?? ANONYMOUS_CONTENT_READ_RETENTION_DAYS
	const now = args?.now ?? new Date()
	const cutoff = new Date(now)
	cutoff.setUTCDate(cutoff.getUTCDate() - retentionDays)
	return { retentionDays, cutoff }
}

function expiredAnonymousContentReadWhere(cutoff: Date) {
	return and(
		isNull(contentRead.contactId),
		isNull(contentRead.userId),
		isNull(contentRead.kitSubscriberId),
		isNull(contentRead.emailSha256),
		lt(contentRead.createdAt, cutoff),
	)
}
