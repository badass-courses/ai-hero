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

import {
	confirmationWindowOf,
	POLL_BUDGET_MS,
} from './drovr-confirmation-poll-state'
const READ_CAP = 50
const ROW_SCAN_CAP = 200
const HEAD_WINDOW_MS = 30 * 60_000
const HEAD_READ_CAP = 10
export const confirmationPositionSchema = z.object({
	requestedAt: z.string().datetime(),
	id: z.string().min(1),
})
const laneSchema = z.object({
	after: confirmationPositionSchema.nullable(),
	blocked: confirmationPositionSchema.optional(),
})
export const drovrConfirmationCursor = z.object({
	sweep: laneSchema,
	head: laneSchema.optional(),
	window: z
		.object({ from: z.string().datetime(), through: z.string().datetime() })
		.optional(),
})
type Position = z.infer<typeof confirmationPositionSchema>
type Recheck = {
	position: Position
	repeat?: boolean
	complete: (retry: boolean) => Promise<void>
	defer: () => Promise<void>
}
type Lane = z.infer<typeof laneSchema>
type Cursor = z.infer<typeof drovrConfirmationCursor>
type Refusal = { httpStatus?: number; retryAt?: number }

export class ConfirmationScanReadError extends Error {
	constructor() {
		super('Confirmation scan query failed')
	}
}
type Unavailable =
	| DrovrListStateUnavailable
	| 'list-state-read-failed'
	| 'no-identity'
	| 'no-contact'
	| 'no-consent-evidence'
	| 'unknown-state'
type SubjectFailure =
	| Unavailable
	| 'event-write-failed'
	| 'confirmation-already-recorded'
const keyPrefix = `ai-hero:${SKILLS_NEWSLETTER_CONFIRMED}:`

/** Metrics only. No Kit reads, event sends, state folds or enrolment repairs. */
export async function observeDrovrSignupConfirmations(args: {
	database?: Pick<typeof db, 'select' | 'insert'>
	to: string
	tier: SkillsConfirmationTier
	cursor?: Cursor | null
	maxReads?: number
	deadline?: number
	backfillBefore?: string
	backfillAfter?: string
	terminalBefore?: string
	onPage?: (cursor: Cursor | null, refusal?: Refusal) => Promise<void>
	health?: { reads: number; failures: number; consecutiveTimeoutsOr5xx: number }
	rechecks?: Recheck[]
	repeatSignupAt?: (contactId: string) => Promise<string | undefined>
	onUnconfirmed?: (position: Position) => Promise<void>
	read: (contactId: string) => Promise<DrovrListStateOutcome>
	onSubjectError?: (failure: {
		contactId: string
		reason: SubjectFailure
	}) => void
	now?: () => number
}) {
	const database = args.database ?? db
	const now = args.now ?? Date.now
	const deadline = args.deadline ?? now() + POLL_BUDGET_MS
	const to = new Date(args.to)
	const floor = new Date(SKILLS_CONFIRMATION_RECONCILIATION_START)
	const terminal = args.terminalBefore
		? Date.parse(args.terminalBefore)
		: -Infinity
	const window = args.cursor?.window ?? confirmationWindowOf(to)
	const recentFrom = new Date(args.backfillBefore ?? window.from)
	const readCap = Math.min(READ_CAP, args.maxReads ?? READ_CAP)
	const headFrom = new Date(to.getTime() - HEAD_WINDOW_MS)
	const daily = args.tier === 'daily'
	const confirmed = alias(contactEvent, 'confirmed')
	const newer = alias(contactEvent, 'newer_request')
	const repository = new DrizzleCaptureMarketingRepository(database)
	const health = args.health ?? {
		reads: 0,
		failures: 0,
		consecutiveTimeoutsOr5xx: 0,
	}
	const seen = new Set<string>()
	const counts = {
		selected: 0,
		read: 0,
		confirmed: 0,
		confirmedProviderDated: 0,
		confirmedProxyDated: 0,
		settledUnconfirmed: 0,
		duplicates: 0,
		unavailable: 0,
		unavailableBeforeRead: 0,
		failed: 0,
	}
	const unavailableByReason: Partial<Record<Unavailable, number>> = {}
	const control: { refusal: Refusal | null } = { refusal: null }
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
		recheck?: Recheck,
	): Promise<Lane | null> {
		if (now() >= deadline) return lane
		const after = lane.after && new Date(lane.after.requestedAt)
		const blockedAt = lane.blocked && new Date(lane.blocked.requestedAt)
		// Drive the bounded range by the DOI (type, occurredAt, id) index.
		// Keep skipped rows in the page so the keyset always advances contiguously.
		// The correlated probe uses the (type, contactId) index, not a global sort.
		const selectPage = async () =>
			database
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
						recheck?.repeat
							? eq(contactEvent.contactId, recheck.position.id)
							: recheck
								? eq(contactEvent.id, recheck.position.id)
								: undefined,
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
						blockedAt && lane.blocked
							? or(
									lt(contactEvent.occurredAt, blockedAt),
									and(
										eq(contactEvent.occurredAt, blockedAt),
										lte(contactEvent.id, lane.blocked.id),
									),
								)
							: undefined,
					),
				)
				.orderBy(desc(contactEvent.occurredAt), desc(contactEvent.id))
				.limit(recheck ? 1 : ROW_SCAN_CAP)
		const rows = await selectPage().catch(() => {
			throw new ConfirmationScanReadError()
		})
		counts.selected += rows.length
		let next = lane
		// Keep the earliest missed position if the poll stops, but continue
		// reading other contacts while the failure may be isolated.
		let missed: Lane | undefined
		let retryRepeat = false
		const readLimit = counts.read + maxReads
		for (const row of rows) {
			if (now() >= deadline) return missed ?? next
			const { contactId, contactExists, providerIdentityId } = row
			const passed = {
				after: { id: row.id, requestedAt: row.requestedAt.toISOString() },
			}
			if (recheck?.repeat && !row.alreadyConfirmed && seen.has(contactId))
				return lane
			if (
				row.alreadyConfirmed ||
				Number(row.repeatedRequest) ||
				seen.has(contactId)
			) {
				next = passed
				continue
			}
			if (!contactExists || !providerIdentityId) {
				counts.unavailableBeforeRead++
				unavailable(contactId, 'no-identity')
				next = passed
				continue
			}
			if (counts.read >= readLimit) return daily && missed ? missed : next
			counts.read++
			seen.add(contactId)
			// A successful scan without confirmation (including unknown list
			// state) is not terminal for a repeat. Refusals return before completion.
			retryRepeat = recheck?.repeat === true
			let state: DrovrListStateOutcome
			let threw = false
			try {
				state = await args.read(contactId)
			} catch {
				threw = true
				state = { unavailable: 'transport' }
			}
			health.reads++
			// A single contact can consistently return 503 while the rest are healthy.
			const status = 'unavailable' in state ? state.httpStatus : undefined
			const serverError = status !== undefined && status >= 500 && status < 600
			health.consecutiveTimeoutsOr5xx =
				serverError ||
				('unavailable' in state && state.unavailable === 'timeout')
					? health.consecutiveTimeoutsOr5xx + 1
					: 0
			if ('unavailable' in state) {
				unavailable(
					contactId,
					threw ? 'list-state-read-failed' : state.unavailable,
				)
				await recheck?.defer()
				const transient =
					serverError ||
					state.unavailable === 'transport' ||
					state.unavailable === 'timeout' ||
					state.unavailable === 'invalid-body'
				if (transient) {
					missed ??= { ...next, blocked: passed.after }
				}
				if (transient || state.httpStatus !== undefined) health.failures++
				if (
					status === 401 ||
					status === 403 ||
					status === 429 ||
					(serverError && state.retryAt !== undefined) ||
					health.consecutiveTimeoutsOr5xx >= 3 ||
					(health.reads === 3 && health.failures === 3)
				) {
					control.refusal = {
						...(status === undefined ? {} : { httpStatus: status }),
						...(state.retryAt === undefined ? {} : { retryAt: state.retryAt }),
					}
					// Don't pin the cursor forever on a cluster of permanent 4xx.
					return (
						missed ??
						(status === 400 || status === 404 || status === 422
							? passed
							: { ...next, blocked: passed.after })
					)
				}
				if (recheck) return lane
				next = passed
				continue
			}
			const previous = next
			next = passed
			if (state.state === 'unknown') {
				unavailable(contactId, state.unknownReason ?? 'unknown-state')
				continue
			}
			if (state.contactId !== contactId) {
				unavailable(contactId, 'contact-mismatch')
				if (recheck) {
					await recheck.defer()
					return lane
				}
				continue
			}
			// Form consent is historical evidence, independent of later
			// suppression (including a top-level stopped state).
			const form = state.forms.find(
				(form) =>
					form.formId === 'skills-newsletter' && form.state === 'confirmed',
			)
			if (!form) {
				if (
					!recheck &&
					state.forms.some(
						(form) =>
							form.formId === 'skills-newsletter' &&
							form.state === 'unconfirmed',
					)
				)
					if (daily && row.requestedAt.getTime() < terminal)
						counts.settledUnconfirmed++
					else await args.onUnconfirmed?.(passed.after)
				continue
			}
			const fact = normalizeContactEvent({
				provider: 'ai-hero',
				providerEventId: `${SKILLS_NEWSLETTER_CONFIRMED}:${contactId}`,
				eventType: SKILLS_NEWSLETTER_CONFIRMED,
				occurredAt: form.confirmedAt
					? new Date(form.confirmedAt).toISOString()
					: ((recheck?.repeat
							? recheck.position.requestedAt
							: await args.repeatSignupAt?.(contactId)) ??
						passed.after.requestedAt),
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
				retryRepeat = false
				if (duplicate) {
					counts.duplicates++
					warn(contactId, 'confirmation-already-recorded')
				} else {
					counts.confirmed++
					if (form.confirmedAt) counts.confirmedProviderDated++
					else counts.confirmedProxyDated++
				}
			} catch {
				failed(contactId, 'event-write-failed')
				control.refusal = {}
				return missed ?? { ...previous, blocked: passed.after }
			}
		}
		await recheck?.complete(retryRepeat)
		// Terminal coverage cannot advance past a missed read. Recent
		// requests come around again when the sweep wraps.
		if (daily && missed) return missed
		return rows.length === ROW_SCAN_CAP ? next : null
	}

	let sweep: Lane | null = args.cursor?.sweep ?? { after: null }
	let head: Lane | null = args.cursor?.head ?? null
	const checkpoint = (): Cursor | null =>
		sweep || head
			? { sweep: sweep ?? { after: null }, ...(head ? { head } : {}), window }
			: null
	const publishPage = () =>
		args.onPage?.(checkpoint(), control.refusal ?? undefined)
	// Ten of the recent reads prioritize new requests; the pinned sweep
	// still reaches every row that was in the 30-day window at cycle start.
	for (const recheck of args.rechecks ?? []) {
		if (control.refusal || now() >= deadline || counts.read >= readCap) break
		const at = new Date(recheck.position.requestedAt)
		// A repeat timestamp is not the event timestamp. Find the latest DOI
		// for that contact; legacy one-shot retries still use the exact row.
		await scan(
			recheck.repeat ? new Date(0) : at,
			recheck.repeat ? to : at,
			false,
			{ after: null },
			1,
			recheck,
		)
	}
	if (!control.refusal && !daily && !sweep.blocked && (head || sweep.after)) {
		const from = head?.blocked
			? new Date(
					Math.min(headFrom.getTime(), Date.parse(head.blocked.requestedAt)),
				)
			: headFrom
		const nextHead = await scan(
			from,
			to,
			false,
			head ?? { after: null },
			Math.min(HEAD_READ_CAP, readCap - counts.read),
		)
		// Restart this fast path at the newest row next poll unless we owe
		// a globally refused read. The sweep owns coverage of the tail.
		head = nextHead?.blocked ? nextHead : null
		await publishPage()
	}
	if (!control.refusal) {
		sweep = await scan(
			daily
				? new Date(
						Math.max(
							floor.getTime(),
							args.backfillAfter ? Date.parse(args.backfillAfter) : -Infinity,
						),
					)
				: new Date(Math.max(floor.getTime(), recentFrom.getTime(), terminal)),
			daily
				? new Date(
						args.cursor?.window?.through ??
							Math.min(recentFrom.getTime(), to.getTime()),
					)
				: new Date(window.through),
			daily,
			sweep,
			readCap - counts.read,
		)
		// Keep the backfill boundary pinned too until this scan wraps.
		if (daily && sweep) {
			window.through = args.cursor?.window?.through ?? recentFrom.toISOString()
		}
		await publishPage()
	}
	return {
		counts,
		cursor: checkpoint(),
		refusal: control.refusal,
		unavailableByReason,
	}
}
