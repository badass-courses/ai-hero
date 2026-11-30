import { db } from '@/db'
import { contactEvent } from '@/db/schema'
import { and, desc, eq, gte, lt, lte, notExists } from 'drizzle-orm'
import { alias } from 'drizzle-orm/mysql-core'

import { DrizzleCaptureMarketingRepository } from './drizzle-capture-repository'
import { DOI_REQUESTED_EVENT_TYPE } from './drovr-doi-signup'
import type { readDrovrListStateOutcome } from './drovr-list-state'
import { normalizeContactEvent } from './normalize-contact-event'
import { drovrConfirmationPage } from './signup-confirmation-drovr'
import {
	SKILLS_CONFIRMATION_RECONCILIATION_START,
	skillsConfirmationDailyRunIndex,
	type SkillsConfirmationTier,
} from './signup-confirmation-reconciler.server'
import { SKILLS_NEWSLETTER_CONFIRMED } from './signup-conversion-events'

const DAY_MS = 86_400_000

/** Metrics only. No Kit reads, event sends, state folds or enrolment repairs. */
export async function observeDrovrSignupConfirmations(args: {
	database?: Pick<typeof db, 'select' | 'insert'>
	to: string
	tier: SkillsConfirmationTier
	read: (contactId: string) => ReturnType<typeof readDrovrListStateOutcome>
	now?: () => number
}) {
	const database = args.database ?? db
	const to = new Date(args.to)
	// Cover 30 complete UTC days of DOI intake at the normal rotation rate.
	// The daily tier spends its page on the older tail, not today's cohort.
	const recentFrom = new Date(to)
	recentFrom.setUTCHours(0, 0, 0, 0)
	recentFrom.setTime(recentFrom.getTime() - 30 * DAY_MS)
	const confirmed = alias(contactEvent, 'confirmed')
	const rows = await database
		.select({
			contactId: contactEvent.contactId,
			providerIdentityId: contactEvent.providerIdentityId,
		})
		.from(contactEvent)
		.where(
			and(
				eq(contactEvent.eventType, DOI_REQUESTED_EVENT_TYPE),
				lte(contactEvent.occurredAt, to),
				args.tier === 'daily'
					? and(
							gte(
								contactEvent.occurredAt,
								new Date(SKILLS_CONFIRMATION_RECONCILIATION_START),
							),
							lt(contactEvent.occurredAt, recentFrom),
						)
					: gte(contactEvent.occurredAt, recentFrom),
				notExists(
					database
						.select({ id: confirmed.id })
						.from(confirmed)
						.where(
							and(
								eq(confirmed.contactId, contactEvent.contactId),
								eq(confirmed.eventType, SKILLS_NEWSLETTER_CONFIRMED),
							),
						),
				),
			),
		)
		.orderBy(desc(contactEvent.occurredAt), desc(contactEvent.id))
	const subjects = new Map<string, (typeof rows)[number]>()
	for (const row of rows) {
		if (!subjects.has(row.contactId)) subjects.set(row.contactId, row)
	}
	const page = drovrConfirmationPage(
		[...subjects.values()].sort((a, b) =>
			a.contactId.localeCompare(b.contactId),
		),
		args.tier === 'daily'
			? skillsConfirmationDailyRunIndex(args.to)
			: Math.floor(to.getTime() / 900_000),
	)
	const repository = new DrizzleCaptureMarketingRepository(database)
	const now = args.now ?? Date.now
	const counts = {
		pending: subjects.size,
		selected: page.length,
		read: 0,
		confirmed: 0,
		unavailable: 0,
	}
	for (const { contactId, providerIdentityId } of page) {
		const state = await args.read(contactId)
		counts.read++
		if (state && 'retryAt' in state) return { counts, retryAt: state.retryAt }
		if (!state || state.contactId !== contactId) {
			counts.unavailable++
			continue
		}
		if (state.state !== 'confirmed') continue
		const form = state.forms.find(
			(form) =>
				form.formId === 'skills-newsletter' && form.state === 'confirmed',
		)
		if (!form) continue
		const fact = normalizeContactEvent({
			provider: 'ai-hero',
			providerEventId: `${SKILLS_NEWSLETTER_CONFIRMED}:${contactId}`,
			eventType: SKILLS_NEWSLETTER_CONFIRMED,
			// The current list-state contract only returns the form's status.
			occurredAt: new Date(form.confirmedAt ?? now()).toISOString(),
			privacyLevel: 'internal',
			message:
				'Observed skills newsletter DOI confirmation in drovr list state',
		})
		await repository.createContactEvent({
			...fact,
			contactId,
			providerIdentityId,
			identityEvidence: { source: 'ai-hero', strength: 'strong' },
			semanticIdempotencyKey: `ai-hero:${SKILLS_NEWSLETTER_CONFIRMED}:${contactId}`,
		})
		counts.confirmed++
	}
	return { counts, retryAt: null }
}
