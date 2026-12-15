'use server'

import { revalidatePath } from 'next/cache'
import {
	WORKSHOP_INTEREST_REQUESTED_EVENT,
	type WorkshopInterestRequested,
} from '@/inngest/events/workshop-interest'
import { inngest } from '@/inngest/inngest.server'
import { kitMirrorWritesEnabled } from '@/lib/kit-mirror-writes'
import {
	conversionIntentContract,
	type ConversionSurface,
} from '@/lib/cta/conversion-intent'
import { interestKitWritesEnabled } from '@/lib/cta/interest-facts'
import { requestInterestFacts } from '@/lib/cta/interest-facts.server'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'

import { workshopInterestFieldKey } from './workshop-interest-config'

/**
 * One-click interest for identified visitors: persist the intent in Inngest
 * and return before Kit is touched. The worker writes the dated field and
 * matching interest_<slug> tag. We do not project the field until Kit confirms it.
 *
 * New visitors go through the intent-aware ConvertKit form, which writes the
 * same field and applies the derived tag after a matching signup receipt.
 */
export async function addWorkshopInterest(
	workshopSlug: string,
	/**
	 * Where the click happened. Changes only the Kit `source` attribution; the
	 * field and tag are the intent's, so a waitlist signup is the same fact
	 * whichever page it was made on.
	 */
	surface: ConversionSurface = 'workshop-page',
) {
	const auth = await getServerAuthSession()
	const user = auth?.session?.user
	if (!user?.email) return { success: false, reason: 'not-subscribed' as const }
	const identity = { email: user.email, name: user.name ?? undefined, via: 'session' as const }

	const expressedAt = new Date()
	const fieldKey = workshopInterestFieldKey(workshopSlug)
	const contract = conversionIntentContract({
		intent: { kind: 'workshop-interest', workshopSlug },
		surface,
		now: expressedAt,
	})

	// The join is a local and drovr fact first, whatever Kit does next.
	const { queued } = await requestInterestFacts({
		email: identity.email,
		fields: contract.fields,
		expressedAt,
		via: 'one-click',
	})
	if (queued > 0 && !interestKitWritesEnabled()) {
		return {
			success: true as const,
			gate: { state: null, fields: { [fieldKey]: contract.fields[fieldKey]! } },
		}
	}

	if (!kitMirrorWritesEnabled()) {
		return { success: false, reason: 'request-failed' as const }
	}

	const event: WorkshopInterestRequested = {
		name: WORKSHOP_INTEREST_REQUESTED_EVENT,
		data: {
			email: identity.email,
			name: identity.name,
			workshopSlug,
			surface,
			expressedAt: expressedAt.toISOString(),
			via: identity.via,
		},
	}

	try {
		await inngest.send(event)
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		await log.error('workshop.interest.failed', {
			workshopSlug,
			via: identity.via,
			fieldKey,
			phase: 'enqueue',
			error: message,
		})
		return { success: false, reason: 'request-failed' as const }
	}

	await log.info('workshop.interest.deferred', {
		workshopSlug,
		via: identity.via,
		fieldKey,
		intentKey: contract.key,
	})

	try {
		revalidatePath(`/workshops/${workshopSlug}`)
	} catch (error) {
		await log.error('workshop.interest.revalidate.failed', {
			workshopSlug,
			error: error instanceof Error ? error.message : String(error),
		})
	}

	return { success: true as const, gate: { state: null, fields: {} } }
}
