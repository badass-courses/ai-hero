import { db } from '@/db'
import { contact, contactEvent, providerIdentity } from '@/db/schema'
import { and, desc, eq, gte, lt, lte, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/mysql-core'
import { z } from 'zod'

import { DrizzleCaptureMarketingRepository } from './drizzle-capture-repository'
import { DOI_REQUESTED_EVENT_TYPE } from './drovr-doi-signup'
import type {
	DrovrListStateOutcome,
	DrovrListStateUnavailable,
} from './drovr-list-state'
import { normalizeContactEvent } from './normalize-contact-event'
import {
	SKILLS_CONFIRMATION_RECONCILIATION_START,
	type SkillsConfirmationTier,
} from './signup-confirmation-reconciler.server'
import { SKILLS_NEWSLETTER_CONFIRMED } from './signup-conversion-events'

const DAY_MS = 86_400_000
const READ_CAP = 50
const ROW_SCAN_CAP = 200
const HEAD_WINDOW_MS = 30 * 60_000
const HEAD_READ_CAP = 10
const MAX_STALLS = 3
// 50 GETs at 1.5s each fit within the work-start budget. The route
// timeout is the backstop for an in-flight MySQL operation.
const POLL_BUDGET_MS = 90_000
const positionSchema = z.object({
	requestedAt: z.string().datetime(),
	id: z.string().min(1),
})
const laneSchema = z.object({
	after: positionSchema.nullable(),
	stall: positionSchema
		.extend({
			attempts: z
				.number()
				.int()
				.min(1)
				.max(MAX_STALLS - 1),
		})
		.optional(),
})
export const drovrConfirmationCursor = z.object({
	sweep: laneSchema,
	head: laneSchema.optional(),
})
type Lane = z.infer<typeof laneSchema>
type Cursor = z.infer<typeof drovrConfirmationCursor>
type Unavailable =
	| DrovrListStateUnavailable
	| 'list-state-read-failed'
	| 'no-contact'
	| 'no-consent-evidence'
type SubjectFailure =
	| Unavailable
	| 'contact-missing'
	| 'provider-identity-missing'
	| 'event-write-failed'
	| 'confirmation-already-recorded'
	| 'stalled-row-skipped'
const keyPrefix = `ai-hero:${SKILLS_NEWSLETTER_CONFIRMED}:`

/** Metrics only. No Kit reads, event sends, state folds or enrolment repairs. */
export async function observeDrovrSignupConfirmations(args: {
	database?: Pick<typeof db, 'select' | 'insert'>
	to: string
	tier: SkillsConfirmationTier
	cursor?: Cursor | null
	read: (contactId: string) => Promise<DrovrListStateOutcome>
	onSubjectError?: (failure: {
		contactId: string
		reason: SubjectFailure
	}) => void
	now?: () => number
}) {
	const database = args.database ?? db
	const now = args.now ?? Date.now
	const deadline = now() + POLL_BUDGET_MS
	const to = new Date(args.to)
	const floor = new Date(SKILLS_CONFIRMATION_RECONCILIATION_START)
	const recentFrom = new Date(to)
	recentFrom.setUTCHours(0, 0, 0, 0)
	recentFrom.setTime(recentFrom.getTime() - 30 * DAY_MS)
	const headFrom = new Date(to.getTime() - HEAD_WINDOW_MS)
	const daily = args.tier === 'daily'
	const confirmed = alias(contactEvent, 'confirmed')
	const newer = alias(contactEvent, 'newer_request')
	const repository = new DrizzleCaptureMarketingRepository(database)
	const seen = new Set<string>()
	const counts = {
		selected: 0,
		read: 0,
		confirmed: 0,
		duplicates: 0,
		unavailable: 0,
		failed: 0,
		stalledSkipped: 0,
	}
	const unavailableByReason: Partial<Record<Unavailable, number>> = {}
	let retryAt: number | null = null
	const warn = (contactId: string, reason: SubjectFailure) =>
		args.onSubjectError?.({ contactId, reason })
	const unavailable = (contactId: string, reason: Unavailable) => {
		counts.unavailable++
		unavailableByReason[reason] = (unavailableByReason[reason] ?? 0) + 1
		warn(contactId, reason)
	}
	const failed = (contactId: string, reason: SubjectFailure) => {
		counts.failed++
		warn(contactId, reason)
	}

	async function scan(
		from: Date,
		upperBound: Date,
		exclusiveUpper: boolean,
		lane: Lane,
		maxReads: number,
	): Promise<Lane | null> {
		if (now() >= deadline) return lane
		const after = lane.after && new Date(lane.after.requestedAt)
		const blockedAt = lane.stall && new Date(lane.stall.requestedAt)
		// Drive the bounded range by the DOI (type, occurredAt, id) index.
		// Keep skipped rows in the page so the keyset always advances contiguously.
		// The correlated probe uses the (type, contactId) index, not a global sort.
		const rows = await database
			.select({
				id: contactEvent.id,
				contactId: contactEvent.contactId,
				requestedAt: contactEvent.occurredAt,
				contactExists: contact.id,
				providerIdentityId: providerIdentity.id,
				alreadyConfirmed: confirmed.id,
				repeatedRequest: sql<number>`exists (select 1 from ${contactEvent} as ${sql.identifier('newer_request')}
				where ${newer.eventType} = ${DOI_REQUESTED_EVENT_TYPE}
				and ${newer.contactId} = ${contactEvent.contactId}
				and ${newer.occurredAt} <= ${to}
				and (${newer.occurredAt} > ${contactEvent.occurredAt}
					or (${newer.occurredAt} = ${contactEvent.occurredAt} and ${newer.id} > ${contactEvent.id})))`,
			})
			.from(contactEvent)
			.leftJoin(contact, eq(contact.id, contactEvent.contactId))
			.leftJoin(
				providerIdentity,
				and(
					eq(providerIdentity.id, contactEvent.providerIdentityId),
					eq(providerIdentity.contactId, contactEvent.contactId),
				),
			)
			.leftJoin(
				confirmed,
				eq(
					confirmed.semanticIdempotencyKey,
					sql`CONCAT(${keyPrefix}, ${contactEvent.contactId})`,
				),
			)
			.where(
				and(
					eq(contactEvent.eventType, DOI_REQUESTED_EVENT_TYPE),
					gte(contactEvent.occurredAt, from),
					exclusiveUpper
						? lt(contactEvent.occurredAt, upperBound)
						: lte(contactEvent.occurredAt, upperBound),
					after && lane.after
						? or(
								lt(contactEvent.occurredAt, after),
								and(
									eq(contactEvent.occurredAt, after),
									lt(contactEvent.id, lane.after.id),
								),
							)
						: undefined,
					blockedAt && lane.stall
						? or(
								lt(contactEvent.occurredAt, blockedAt),
								and(
									eq(contactEvent.occurredAt, blockedAt),
									lte(contactEvent.id, lane.stall.id),
								),
							)
						: undefined,
				),
			)
			.orderBy(desc(contactEvent.occurredAt), desc(contactEvent.id))
			.limit(ROW_SCAN_CAP)
		counts.selected += rows.length
		let next = lane
		const readLimit = counts.read + maxReads
		for (const row of rows) {
			if (now() >= deadline) return next
			const { contactId, contactExists, providerIdentityId } = row
			const passed = {
				after: { id: row.id, requestedAt: row.requestedAt.toISOString() },
			}
			if (
				row.alreadyConfirmed ||
				Number(row.repeatedRequest) ||
				seen.has(contactId)
			) {
				next = passed
				continue
			}
			if (!contactExists || !providerIdentityId) {
				failed(
					contactId,
					!contactExists ? 'contact-missing' : 'provider-identity-missing',
				)
				next = passed
				continue
			}
			if (counts.read >= readLimit) return next
			counts.read++
			seen.add(contactId)
			let state: DrovrListStateOutcome
			try {
				state = await args.read(contactId)
			} catch {
				unavailable(contactId, 'list-state-read-failed')
				next = passed
				continue
			}
			if ('unavailable' in state) {
				unavailable(contactId, state.unavailable)
				if (state.retryAt !== undefined) {
					retryAt = state.retryAt
					const attempts =
						next.stall?.id === row.id ? next.stall.attempts + 1 : 1
					if (attempts < MAX_STALLS)
						return { ...next, stall: { ...passed.after, attempts } }
					counts.stalledSkipped++
					warn(contactId, 'stalled-row-skipped')
					return passed
				}
				next = passed
				continue
			}
			next = passed
			if (state.state === 'unknown' && state.unknownReason) {
				unavailable(contactId, state.unknownReason)
				continue
			}
			if (state.contactId !== contactId) {
				unavailable(contactId, 'contact-mismatch')
				continue
			}
			if (
				state.state !== 'confirmed' ||
				state.stops.some(
					({ scope }) =>
						scope === 'all' || scope === 'value-path-skills-course',
				)
			)
				continue
			const form = state.forms.find(
				(form) =>
					form.formId === 'skills-newsletter' && form.state === 'confirmed',
			)
			if (!form) continue
			const fact = normalizeContactEvent({
				provider: 'ai-hero',
				providerEventId: `${SKILLS_NEWSLETTER_CONFIRMED}:${contactId}`,
				eventType: SKILLS_NEWSLETTER_CONFIRMED,
				occurredAt: form.confirmedAt
					? new Date(form.confirmedAt).toISOString()
					: passed.after.requestedAt,
				privacyLevel: 'internal',
				message:
					'Observed skills newsletter DOI confirmation in drovr list state',
			})
			try {
				let duplicate = false
				await repository.createContactEvent(
					{
						...fact,
						contactId,
						providerIdentityId,
						identityEvidence: { source: 'ai-hero', strength: 'weak' },
						payloadSummary: {
							...fact.payloadSummary,
							confirmedAtSource: form.confirmedAt
								? 'provider'
								: 'doi-request-proxy',
						},
						semanticIdempotencyKey: `${keyPrefix}${contactId}`,
					},
					{
						onExisting: () => {
							duplicate = true
						},
					},
				)
				if (duplicate) {
					counts.duplicates++
					warn(contactId, 'confirmation-already-recorded')
				} else counts.confirmed++
			} catch {
				failed(contactId, 'event-write-failed')
			}
		}
		return rows.length === ROW_SCAN_CAP ? next : null
	}

	let sweep: Lane | null = args.cursor?.sweep ?? { after: null }
	let head: Lane | null = args.cursor?.head ?? null
	// When the historical sweep is away from the head, reserve up to ten
	// reads for the last two quarter-hour slots. Unused reads go to the sweep.
	// Resume an interrupted lane before starting another one against drovr.
	if (
		!daily &&
		!sweep.stall &&
		(head ||
			(sweep.after && Date.parse(sweep.after.requestedAt) < headFrom.getTime()))
	) {
		head = await scan(
			headFrom,
			to,
			false,
			head ?? { after: null },
			HEAD_READ_CAP,
		)
	}
	if (retryAt === null)
		sweep = await scan(
			daily ? floor : new Date(Math.max(floor.getTime(), recentFrom.getTime())),
			daily ? recentFrom : to,
			daily,
			sweep,
			READ_CAP - counts.read,
		)
	const cursor: Cursor | null =
		sweep || head
			? { sweep: sweep ?? { after: null }, ...(head ? { head } : {}) }
			: null
	return { counts, cursor, retryAt, unavailableByReason }
}
