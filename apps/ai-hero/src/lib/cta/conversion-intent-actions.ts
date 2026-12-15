'use server'

import { emailListProvider } from '@/coursebuilder/email-list-provider'
import { env } from '@/env.mjs'
import type { EnrolmentIdentity } from '@/lib/enrolment-identity'
import { kitMirrorWritesEnabled } from '@/lib/kit-mirror-writes'
import { setSubscriberCookie } from '@/lib/subscriber-cookie.server'
import { SubscriberSchema } from '@/schemas/subscriber'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'

import { projectKitInterestTag } from './conversion-interest-projection.server'
import { interestKitWritesEnabled } from './interest-facts'
import { requestInterestFacts } from './interest-facts.server'
import { reportVerifiedUnconfirmed } from './verified-unconfirmed'
import {
	conversionIntentContract,
	type GenericKnownConversionIntent,
	type ConversionSurface,
	withConfirmedConversionFields,
} from './conversion-intent'

/**
 * Complete an intent for a signed-in reader without asking for their email.
 *
 * Skills-course enrollment deliberately keeps its specialised action because
 * it also starts the learner workflow. Workshops keep theirs because they
 * revalidate the workshop route. The generic seam starts with cohort waitlists
 * and can absorb another intent only when its whole side-effect contract is
 * represented here.
 */
export async function completeKnownConversionIntent({
	intent,
	surface,
}: {
	intent: GenericKnownConversionIntent
	surface: ConversionSurface
}) {
	const auth = await getServerAuthSession().catch(() => null)
	const session = auth?.session
	const email = session?.user?.email?.trim()
	const contract = conversionIntentContract({ intent, surface })

	if (!email) {
		await log.warn('cta.intent.no.identity', {
			intentKey: contract.key,
			surface,
		})
		return { success: false as const, reason: 'not-identified' as const }
	}

	const identity: EnrolmentIdentity = {
		email,
		name: session?.user?.name ?? undefined,
		via: 'session',
	}
	// The join is a local and drovr fact first, whatever Kit does next.
	const { queued } = await requestInterestFacts({
		email: identity.email,
		fields: contract.fields,
		via: 'one-click',
	})
	if (queued > 0 && !interestKitWritesEnabled()) {
		// The owned fact is the join. No Kit record or browser cookie is needed.
		await log.info('cta.intent.completed', {
			intentKey: contract.key,
			surface,
			via: identity.via,
			store: 'interest-facts',
		})
		return { success: true as const, confirmationRequired: false as const }
	}

	// No Kit fallback after the master cut if the owned fact could not queue.
	if (!kitMirrorWritesEnabled()) {
		return { success: false as const, reason: 'request-failed' as const }
	}

	try {
		const updated = await emailListProvider.subscribeToList({
			listId: contract.formId ?? env.CONVERTKIT_SIGNUP_FORM,
			listType: 'form',
			user: {
				email: identity.email,
				name: identity.name,
			} as any,
			fields: contract.fields,
		})

		const returned = SubscriberSchema.parse(updated)
		if (returned.email_address?.trim().toLowerCase() !== email.toLowerCase()) {
			throw new Error('Kit did not confirm the session address')
		}
		const subscribed = withConfirmedConversionFields(returned, contract.fields)
		await setSubscriberCookie(subscribed)

		// The field is canonical. A tag is a derived Kit projection, so a tag API
		// failure is logged for repair but cannot turn this successful field write
		// into an error under the reader's cursor.
		if (contract.tagName) {
			await projectKitInterestTag(email, contract.tagName)
		}

		await log.info('cta.intent.completed', {
			intentKey: contract.key,
			surface,
			via: identity.via,
			subscriberId: subscribed.id,
		})

		if (subscribed.state !== 'active') {
			await reportVerifiedUnconfirmed({
				identity,
				subscriber: subscribed,
				intentKey: contract.key,
			})
			return { success: true as const, confirmationRequired: true as const }
		}

		return { success: true as const, confirmationRequired: false as const }
	} catch (error) {
		await log.error('cta.intent.failed', {
			intentKey: contract.key,
			surface,
			via: identity.via,
			error: error instanceof Error ? error.message : String(error),
		})
		return { success: false as const, reason: 'request-failed' as const }
	}
}
