import { emailEquivalenceKey } from './contact-email-equivalence'

export const CONFIRM_RECONCILER_OFF_KIT_FLAG =
	'AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED'

export function confirmationReconcilerOffKitEnabled(
	env: Readonly<Record<string, string | undefined>> = process.env,
) {
	return env[CONFIRM_RECONCILER_OFF_KIT_FLAG] === 'true'
}

/** Persisted intake evidence, not today's DROVR_DOI_FORMS setting. */
export type DrovrConfirmationSubject = {
	contactId: string
	emailKey: string | null
	requestedAt: string
}

export function legacyKitConfirmationSubscribers<T extends { email: string }>(
	subscribers: readonly T[],
	owned: readonly DrovrConfirmationSubject[],
): T[] {
	const ownedKeys = new Set(owned.map((row) => row.emailKey).filter(Boolean))
	return subscribers.filter(
		(row) => !ownedKeys.has(emailEquivalenceKey(row.email)),
	)
}
