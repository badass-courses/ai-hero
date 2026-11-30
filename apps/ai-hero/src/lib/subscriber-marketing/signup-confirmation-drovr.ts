import { emailEquivalenceKey } from './contact-email-equivalence'
import type { DrovrListState } from './drovr-list-state'

export const CONFIRM_RECONCILER_OFF_KIT_FLAG =
	'AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED'

export function confirmationReconcilerOffKitEnabled(
	env: Readonly<Record<string, string | undefined>> = process.env,
) {
	return env[CONFIRM_RECONCILER_OFF_KIT_FLAG] === 'true'
}

/** Rotate through the cohort without exceeding 50 reads per poll. */
export function drovrConfirmationPage<T>(subjects: readonly T[], runIndex: number) {
	const cap = 50
	if (!subjects.length) return []
	const offset = (runIndex * cap) % subjects.length
	const end = offset + Math.min(cap, subjects.length)
	return subjects
		.slice(offset, end)
		.concat(subjects.slice(0, Math.max(0, end - subjects.length)))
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

/**
 * DOI enrolment is already owed atomically by drovr's confirm batch. This
 * observes consent, not a second enrolment pipeline: confirm.fold and the
 * drovr outbox drain own repair even when Kit is unreachable. Unknowns
 * remain pending and are read again; nothing here marks a signup done.
 */
export async function reconcileDrovrConfirmations(args: {
	subjects: readonly DrovrConfirmationSubject[]
	window: { from: string; to: string }
	/** Daily tier advances by one each day, not by 96 quarter-hour slots. */
	runIndex?: number
	read: (contactId: string) => Promise<DrovrListState | null>
}) {
	const subjects = args.subjects.filter((row) => {
		// No usable address key means ownership cannot safely exclude a Kit
		// record. Count it, leave the existing legacy evidence guard in charge.
		if (!row.emailKey) return false
		const at = Date.parse(row.requestedAt)
		return (
			at >= Date.parse(args.window.from) && at <= Date.parse(args.window.to)
		)
	})
	const selected = drovrConfirmationPage(
		subjects,
		args.runIndex ?? Math.floor(Date.parse(args.window.to) / 900_000),
	)
	const counts = {
		selected: selected.length,
		unkeyed: args.subjects.filter((row) => !row.emailKey).length,
		confirmed: 0,
		unconfirmed: 0,
		stopped: 0,
		unknown: 0,
		deferred: subjects.length - selected.length,
	}
	for (const subject of selected) {
		let state: DrovrListState | null
		try {
			state = await args.read(subject.contactId)
		} catch {
			state = null
		}
		if (!state || state.contactId !== subject.contactId) counts.unknown += 1
		else if (
			state.state === 'stopped' ||
			state.stops.some((stop) =>
				['all', 'value-path-skills-course'].includes(stop.scope),
			)
		)
			counts.stopped += 1
		else if (
			state.forms.some(
				(form) =>
					form.formId === 'skills-newsletter' && form.state === 'confirmed',
			)
		)
			counts.confirmed += 1
		else if (
			state.forms.some(
				(form) =>
					form.formId === 'skills-newsletter' && form.state === 'unconfirmed',
			)
		)
			counts.unconfirmed += 1
		else counts.unknown += 1
	}
	return { owner: 'drovr-confirm-fold-and-outbox' as const, counts }
}
