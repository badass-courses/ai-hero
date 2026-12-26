import 'server-only'

import { db } from '@/db'
import { DrizzleCaptureMarketingRepository } from '@/lib/subscriber-marketing/drizzle-capture-repository'
import { readDrovrEmailDelivery } from '@/lib/subscriber-marketing/drovr-email-delivery'
import {
	DROVR_AUTHORITY_TENANT_ID,
	drovrApiKeyForTenant,
} from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import { resolveDrovrApiBaseUrl } from '@/lib/subscriber-marketing/drovr-unsubscribe-page'
import { isValuePathIntentCompleted } from '@/lib/subscriber-marketing/value-path-completion'

import type { SkillsCoursePath } from './course-lessons'

/** The last email of each path, which comes after lesson 7. */
const LAST_EMAIL = {
	personal: 'ai-hero-skills-workflow.email-7',
	team: 'ai-hero-skills-team-workflow.team-email-7',
} satisfies Record<SkillsCoursePath, string>
const PATHS = ['personal', 'team'] as const

export type SkillsCourseProgress =
	| { status: 'finished'; sent: SkillsCoursePath[] }
	| { status: 'not-finished' }
	/** drovr didn't answer in time. Promise nothing, and never say it's over. */
	| { status: 'unknown' }

/**
 * Whether someone has been sent the whole course. Read only, and never throws.
 *
 * drovr decides. Our own record of the emails counts only for someone drovr has
 * never sent this course, because people have taken it a second time there.
 */
export async function readSkillsCourseProgress(
	contactId: string,
): Promise<SkillsCourseProgress> {
	try {
		const config = {
			baseUrl: resolveDrovrApiBaseUrl({
				DROVR_API_BASE_URL: process.env.DROVR_API_BASE_URL,
				DROVR_SHADOW_INGEST_URL: process.env.DROVR_SHADOW_INGEST_URL,
			}),
			apiKey: drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID),
		}
		const reads = await Promise.all(
			PATHS.map(async (path) => {
				const read = await readDrovrEmailDelivery({
					contactId,
					email: LAST_EMAIL[path],
					config,
					timeoutMs: 2_000,
				})
				return { path, status: read.ok ? read.delivery.status : 'unreadable' }
			}),
		)
		const sent = reads
			.filter(({ status }) => status === 'delivered')
			.map(({ path }) => path)
		if (sent.length > 0) return { status: 'finished', sent }
		if (reads.some(({ status }) => status === 'unreadable'))
			return { status: 'unknown' }
		if (reads.some(({ status }) => status !== 'not-started'))
			return { status: 'not-finished' }

		const emails = await new DrizzleCaptureMarketingRepository(
			db,
		).findValuePathEmailSideEffectIntentsByContact(contactId)
		const sentBefore = PATHS.filter((path) =>
			emails.some(
				(email) =>
					email.status === 'completed' &&
					isValuePathIntentCompleted(email) &&
					email.metadata.emailResourceId === LAST_EMAIL[path],
			),
		)
		return sentBefore.length > 0
			? { status: 'finished', sent: sentBefore }
			: { status: 'not-finished' }
	} catch {
		return { status: 'unknown' }
	}
}
