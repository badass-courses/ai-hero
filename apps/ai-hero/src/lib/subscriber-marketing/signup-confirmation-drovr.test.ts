import { describe, expect, it } from 'vitest'
import {
	confirmationReconcilerOffKitEnabled,
	legacyKitConfirmationSubscribers,
} from './signup-confirmation-drovr'
import { emailEquivalenceKey } from './contact-email-equivalence'

describe('persisted DOI ownership', () => {
	it('is default off, and only literal true enables it', () => {
		for (const raw of [undefined, '', 'false', '1', 'TRUE']) {
			expect(
				confirmationReconcilerOffKitEnabled({
					AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED: raw,
				}),
			).toBe(false)
		}
		expect(
			confirmationReconcilerOffKitEnabled({
				AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED: 'true',
			}),
		).toBe(true)
	})
	it('filters persisted DOI addresses before legacy confirmation/tag/sequence decisions, independent of Kit id', () => {
		const subscribers = [
			{ email: 'LEARNER@example.test' },
			{ email: 'legacy@example.test' },
		]
		expect(
			legacyKitConfirmationSubscribers(subscribers, [
				{
					contactId: 'doi-contact',
					emailKey: emailEquivalenceKey('learner@example.test'),
					requestedAt: '2026-10-29T00:00:00Z',
				},
			]),
		).toEqual([subscribers[1]])
	})
})
