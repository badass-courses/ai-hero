import { db } from '@/db'
import { contact, contactEvent, providerIdentity } from '@/db/schema'
import { and, asc, eq, gt, gte, lt, lte, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/mysql-core'
import { z } from 'zod'

import { DrizzleCaptureMarketingRepository } from './drizzle-capture-repository'
import { DOI_REQUESTED_EVENT_TYPE } from './drovr-doi-signup'
import type { readDrovrListStateOutcome } from './drovr-list-state'
import { normalizeContactEvent } from './normalize-contact-event'
import {
	SKILLS_CONFIRMATION_RECONCILIATION_START,
	type SkillsConfirmationTier,
} from './signup-confirmation-reconciler.server'
import { SKILLS_NEWSLETTER_CONFIRMED } from './signup-conversion-events'

const DAY_MS = 86_400_000
const PAGE_SIZE = 50
// The HTTP adapter has a 1.5s timeout per GET. Stop starting work after
// 90s even if DB calls are slow; the route's 800s cap is the hard backstop.
const POLL_BUDGET_MS = 90_000
export const drovrConfirmationCursor = z.object({
	requestedAt: z.string().datetime(),
	id: z.string().min(1),
})
type Cursor = z.infer<typeof drovrConfirmationCursor>
type SubjectFailure =
	| 'contact-missing'
	| 'provider-identity-missing'
	| 'list-state-read-failed'
	| 'contact-mismatch'
	| 'event-write-failed'
	| 'confirmation-already-recorded'
const keyPrefix = `ai-hero:${SKILLS_NEWSLETTER_CONFIRMED}:`

/** Metrics only. No Kit reads, event sends, state folds or enrolment repairs. */
export async function observeDrovrSignupConfirmations(args: {
	database?: Pick<typeof db, 'select' | 'insert'>
	to: string
	tier: SkillsConfirmationTier
	cursor?: Cursor | null
	read: (contactId: string) => ReturnType<typeof readDrovrListStateOutcome>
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
	const recentFrom = new Date(to)
	recentFrom.setUTCHours(0, 0, 0, 0)
	recentFrom.setTime(recentFrom.getTime() - 30 * DAY_MS)
	const confirmed = alias(contactEvent, 'confirmed')
	const from =
		args.tier === 'daily'
			? new Date(SKILLS_CONFIRMATION_RECONCILIATION_START)
			: recentFrom
	const cursor = args.cursor && new Date(args.cursor.requestedAt)
	// Page the DOI event index, not the shrinking set of unrecorded contacts.
	// The confirmation join is one lookup per row on the unique semantic key.
	const rows = await database
		.select({
			id: contactEvent.id,
			contactId: contactEvent.contactId,
			requestedAt: contactEvent.occurredAt,
			contactExists: contact.id,
			providerIdentityId: providerIdentity.id,
			alreadyConfirmed: confirmed.id,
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
				args.tier === 'daily'
					? lt(contactEvent.occurredAt, recentFrom)
					: lte(contactEvent.occurredAt, to),
				cursor && args.cursor
					? or(
							gt(contactEvent.occurredAt, cursor),
							and(
								eq(contactEvent.occurredAt, cursor),
								gt(contactEvent.id, args.cursor.id),
							),
						)
					: undefined,
			),
		)
		.orderBy(asc(contactEvent.occurredAt), asc(contactEvent.id))
		.limit(PAGE_SIZE)
	const repository = new DrizzleCaptureMarketingRepository(database)
	const written = new Set<string>()
	const counts = {
		selected: rows.length,
		read: 0,
		confirmed: 0,
		duplicates: 0,
		unavailable: 0,
		failed: 0,
	}
	let last = args.cursor ?? null
	let scanned = 0
	const failure = (contactId: string, reason: SubjectFailure) => {
		counts.failed++
		args.onSubjectError?.({ contactId, reason })
	}
	for (const row of rows) {
		if (now() >= deadline) return { counts, cursor: last, retryAt: null }
		const { contactId, contactExists, providerIdentityId } = row
		const advance = () => {
			last = { id: row.id, requestedAt: row.requestedAt.toISOString() }
			scanned++
		}
		if (row.alreadyConfirmed || written.has(contactId)) {
			advance()
			continue
		}
		if (!contactExists || !providerIdentityId) {
			failure(
				contactId,
				!contactExists ? 'contact-missing' : 'provider-identity-missing',
			)
			advance()
			continue
		}
		counts.read++
		let state: Awaited<ReturnType<typeof args.read>>
		try {
			state = await args.read(contactId)
		} catch {
			failure(contactId, 'list-state-read-failed')
			advance()
			continue
		}
		// Retry the refused row, not everything preceding it, after the hold.
		if (state && 'retryAt' in state)
			return { counts, cursor: last, retryAt: state.retryAt }
		advance()
		if (!state) {
			counts.unavailable++
			continue
		}
		if (state.contactId !== contactId) {
			failure(contactId, 'contact-mismatch')
			continue
		}
		if (state.state !== 'confirmed') continue
		const form = state.forms.find(
			(form) =>
				form.formId === 'skills-newsletter' && form.state === 'confirmed',
		)
		if (!form) continue
		const occurredAt = form.confirmedAt
			? new Date(form.confirmedAt).toISOString()
			: row.requestedAt.toISOString()
		const fact = normalizeContactEvent({
			provider: 'ai-hero',
			providerEventId: `${SKILLS_NEWSLETTER_CONFIRMED}:${contactId}`,
			eventType: SKILLS_NEWSLETTER_CONFIRMED,
			occurredAt,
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
			written.add(contactId)
			if (duplicate) {
				counts.duplicates++
				args.onSubjectError?.({
					contactId,
					reason: 'confirmation-already-recorded',
				})
			} else counts.confirmed++
		} catch {
			failure(contactId, 'event-write-failed')
		}
	}
	return { counts, cursor: scanned === PAGE_SIZE ? last : null, retryAt: null }
}
