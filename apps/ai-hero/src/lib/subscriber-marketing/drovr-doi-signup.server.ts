import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { after } from 'next/server'

import { db } from '@/db'
import { contact } from '@/db/schema'
import { DROVR_SIGNUP_REQUESTED_EVENT } from '@/inngest/events/drovr'
import { inngest } from '@/inngest/inngest.server'
import { log } from '@/server/logger'

import { DrizzleCaptureMarketingRepository } from './drizzle-capture-repository'
import {
	buildDrovrSignupRequest,
	DOI_DROVR_FORM_IDS,
	DoiSignupContactAmbiguousError,
	resolveDoiSignupContact,
} from './drovr-doi-signup'
import type { OptInAttribution } from './opt-in-attribution'
import { queueConfirmationRechecks } from './signup-confirmation-rechecks.server'

function contactCreatedAt(value: unknown): string {
	const timestamp =
		value instanceof Date
			? value.getTime()
			: typeof value === 'string'
				? Date.parse(value)
				: NaN
	if (!Number.isFinite(timestamp)) throw new DoiSignupContactAmbiguousError()
	return new Date(timestamp).toISOString()
}

/**
 * One double opt-in signup, for any entry point (the form route, the
 * /skills tag-me and recovery actions): find or create the contact without Kit, then
 * hand drovr the signup durably. drovr sends the confirmation email and
 * births the course on confirmation. Throws on any failure; callers answer
 * their own error and never fall back to Kit.
 */
export async function requestDrovrDoiSignup(args: {
	email: string
	name?: string
	kitFormId: number
	page: string
	optInAttribution?: OptInAttribution
	/** Which entry point, for the log. */
	entry: 'form' | 'tag-me' | 'recovery'
	/** Replaying a durable click must not ask for a resend. */
	submission?: { id: string; occurredAt: string }
}): Promise<{ contactId: string }> {
	const drovrFormId = DOI_DROVR_FORM_IDS.get(args.kitFormId)
	if (!drovrFormId) {
		throw new Error(
			`Kit form ${args.kitFormId} has no drovr double opt-in form`,
		)
	}
	const now = args.submission?.occurredAt ?? new Date().toISOString()
	const submissionId = args.submission?.id ?? randomUUID()
	const { contactId, repeatSignup } = await resolveDoiSignupContact({
		repository: new DrizzleCaptureMarketingRepository(db),
		findContactsByEmailKey: async (emailKey) =>
			(
				await db
					.select({
						id: contact.id,
						userId: contact.userId,
						createdAt: contact.createdAt,
					})
					.from(contact)
					.where(eq(contact.emailKey, emailKey))
			).map((row) => ({ ...row, createdAt: contactCreatedAt(row.createdAt) })),
		onAmbiguousResolved: async (resolution) => {
			await log
				.info('doi.signup.contact.ambiguous_resolved', resolution)
				.catch(() => undefined)
		},
		email: args.email,
		name: args.name,
		drovrFormId,
		optInAttribution: args.optInAttribution,
		now,
	})
	await inngest.send({
		id: `drovr-signup:${submissionId}`,
		name: DROVR_SIGNUP_REQUESTED_EVENT,
		data: buildDrovrSignupRequest({
			contactId,
			drovrFormId,
			occurredAt: now,
			submissionId,
			page: args.page,
		}),
	})
	if (repeatSignup) {
		// The signup is already handed off, so not even the warning may fail it.
		const warn = async () => {
			try {
				await log.warn('doi.signup.recheck_failed', {})
			} catch {}
		}
		try {
			after(() =>
				queueConfirmationRechecks([contactId], new Date(now)).catch(warn),
			)
		} catch {
			void warn()
		}
	}
	try {
		await log.info('skills.newsletter.doi.requested', {
			formId: args.kitFormId,
			contactId,
			entry: args.entry,
			hasAttribution: Boolean(args.optInAttribution),
		})
	} catch {
		// The signup has already been handed off. Do not invite a resubmission.
	}
	return { contactId }
}
