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

/** The last email of the personal and team paths, sent after lesson 7. */
const LAST_EMAILS = [
	'ai-hero-skills-workflow.email-7',
	'ai-hero-skills-team-workflow.team-email-7',
]

/**
 * `unknown` means drovr didn't answer in time: promise nothing, and never say
 * the course is over.
 */
export type SkillsCourseProgress = 'finished' | 'not-finished' | 'unknown'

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
			LAST_EMAILS.map((email) =>
				readDrovrEmailDelivery({ contactId, email, config, timeoutMs: 2_000 }),
			),
		)
		const statuses = reads.map((read) => read.ok && read.delivery.status)
		if (statuses.includes('delivered')) return 'finished'
		if (statuses.includes(false)) return 'unknown'
		if (statuses.some((status) => status !== 'not-started'))
			return 'not-finished'

		const emails = await new DrizzleCaptureMarketingRepository(
			db,
		).findValuePathEmailSideEffectIntentsByContact(contactId)
		return emails.some(
			(email) =>
				email.status === 'completed' &&
				isValuePathIntentCompleted(email) &&
				LAST_EMAILS.includes(String(email.metadata.emailResourceId)),
		)
			? 'finished'
			: 'not-finished'
	} catch {
		return 'unknown'
	}
}
