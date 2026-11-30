import { db } from '@/db'
import {
	contact,
	contactEvent,
	contactState,
	googleAdsSignupConversionUpload,
} from '@/db/schema'
import { prepareGoogleAdsSignupConversion } from '@/lib/google-ads-signup-conversion-upload'
import type { OptInAttribution } from '@/lib/subscriber-marketing/opt-in-attribution'
import { SKILLS_SIGNUP_CONVERSION_EVENTS } from '@/lib/subscriber-marketing/signup-conversion-events'
import { readConfirmationCoverage } from '@/lib/subscriber-marketing/drovr-confirmation-coverage.server'
import { and, count, countDistinct, desc, eq, gte, inArray, sql } from 'drizzle-orm'

type LedgerStatus = 'processing' | 'uploaded' | 'failed' | 'validated'

export function summarizeLocalSignupConversionStatus(input: {
	realGclidContactIds: readonly string[]
	ledgerRows: readonly { contactId: string; status: string }[]
}) {
	const latestStatusByContact = new Map<string, string>()
	for (const row of input.ledgerRows) {
		if (!latestStatusByContact.has(row.contactId)) {
			latestStatusByContact.set(row.contactId, row.status)
		}
	}
	const countStatus = (status: LedgerStatus) =>
		input.realGclidContactIds.filter(
			(contactId) => latestStatusByContact.get(contactId) === status,
		).length
	const unrecorded = input.realGclidContactIds.filter(
		(contactId) => !latestStatusByContact.has(contactId),
	).length
	const processing = countStatus('processing')
	return {
		recordedRealGclidSignups: input.realGclidContactIds.length,
		pending: unrecorded + processing,
		unrecorded,
		processing,
		uploaded: countStatus('uploaded') + countStatus('validated'),
		failed: countStatus('failed'),
	}
}

export async function getLocalSignupConversionStatus(options: {
	startAt: Date
	endAt: Date
	limit?: number
}, database: Pick<typeof db, 'select'> = db) {
	const limit = options.limit ?? 5000
	const rows = await database
		.select({
			contactId: contact.id,
			attribution: contactState.optInAttribution,
		})
		.from(contactState)
		.innerJoin(contact, eq(contact.id, contactState.contactId))
		.orderBy(desc(contactState.updatedAt))
		.limit(limit)
	const candidates = rows.flatMap((row) => {
		const attribution = row.attribution as OptInAttribution | null
		const occurredAt = attribution?.subscribedAt
		if (!attribution || !occurredAt) return []
		const occurred = new Date(occurredAt)
		return occurred >= options.startAt && occurred < options.endAt
			? [{ contactId: row.contactId, occurredAt, attribution }]
			: []
	})
	const realGclidContactIds = [
		...new Set(
			candidates.flatMap((candidate) => {
				const prepared = prepareGoogleAdsSignupConversion({
					candidate,
					conversionActionResourceName: 'read-only-status-probe',
				})
				return prepared.ok && prepared.conversion.clickIdType === 'gclid'
					? [candidate.contactId]
					: []
			}),
		),
	]
	const ledgerRows = realGclidContactIds.length
		? await database
				.select({
					contactId: googleAdsSignupConversionUpload.contactId,
					status: googleAdsSignupConversionUpload.status,
				})
				.from(googleAdsSignupConversionUpload)
				.where(
					inArray(
						googleAdsSignupConversionUpload.contactId,
						realGclidContactIds,
					),
				)
				.orderBy(desc(googleAdsSignupConversionUpload.updatedAt))
		: []
	const inWindow = and(
		gte(contactEvent.occurredAt, options.startAt),
		sql`${contactEvent.occurredAt} < ${options.endAt}`,
	)
	const [allSource] = await database.select({
		conversionEvents: count(),
		uniqueSignups: countDistinct(contactEvent.contactId),
		events: count(sql`CASE WHEN ${contactEvent.eventType} = 'skills-newsletter.subscribed' THEN 1 END`),
		uniqueLearners: countDistinct(sql`CASE WHEN ${contactEvent.eventType} = 'skills-newsletter.subscribed' THEN ${contactEvent.contactId} END`),
	}).from(contactEvent).where(and(inWindow, inArray(contactEvent.eventType, SKILLS_SIGNUP_CONVERSION_EVENTS)))

	return {
		readOnly: true,
		window: {
			startAt: options.startAt.toISOString(),
			endAt: options.endAt.toISOString(),
		},
		localConversionStatus: summarizeLocalSignupConversionStatus({
			realGclidContactIds,
			ledgerRows,
		}),
		confirmationCoverage: await readConfirmationCoverage(options.endAt),
		allSourceSignups: {
			events: Number(allSource?.events ?? 0),
			uniqueLearners: Number(allSource?.uniqueLearners ?? 0),
			conversionEvents: Number(allSource?.conversionEvents ?? 0),
			uniqueSignups: Number(allSource?.uniqueSignups ?? 0),
			countTypes: {
				events: 'skills-newsletter.subscribed ContactEvent records',
				uniqueLearners: 'distinct ContactEvent.contactId values',
				conversionEvents: 'raw subscription and DOI confirmation ContactEvent records',
				uniqueSignups: 'distinct contacts with subscription or DOI confirmation records',
			},
		},
		candidateScanLimit: limit,
		candidateScanTruncated: rows.length === limit,
		privacy:
			'aggregate-only-no-click-ids-no-emails-no-contact-ids-no-ledger-ids',
	}
}
