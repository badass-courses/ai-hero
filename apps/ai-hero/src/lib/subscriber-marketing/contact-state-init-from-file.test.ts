import { describe, expect, it, vi } from 'vitest'

import {
	initContactStatesFromIds,
	StateInitSyncError,
	stateInitEventId,
	type StateInitRepository,
} from './contact-state-init-from-file'
import type { ContactEventRecord, ContactRecord, ContactState } from './types'

const now = '2026-12-03T20:30:00.000Z'
const contact = (id: string, extra: Partial<ContactRecord> = {}) =>
	({
		id,
		email: `${id}@example.test`,
		name: 'Ada',
		lifecycle: 'new',
		isProvisional: true,
		createdAt: now,
		updatedAt: now,
		...extra,
	}) as ContactRecord

function harness(
	overrides: {
		contacts?: ContactRecord[]
		states?: Record<string, Partial<ContactState>>
		events?: Record<string, string[]>
		kit?: Record<string, { kitSubscriberId?: string; identityConflict: boolean }>
		buyers?: string[]
		sync?: 'requested' | 'off' | 'failed'
		syncEnabled?: boolean
	} = {},
) {
	const contacts = new Map(
		(overrides.contacts ?? [contact('kit-buyer')]).map((c) => [c.id, c]),
	)
	const states = new Map<string, ContactState>(
		Object.entries(overrides.states ?? {}).map(([id, s]) => [
			id,
			{ id: `state-${id}`, contactId: id, reviewSignals: [], ...s } as ContactState,
		]),
	)
	const upserts: ContactState[] = []
	const repository: StateInitRepository = {
		findContactById: (id) => contacts.get(id),
		findCurrentContactState: (id) => states.get(id),
		findContactEventsByType: (id, type) =>
			(overrides.events?.[id] ?? [])
				.filter((t) => t === type)
				.map(
					(eventType) =>
						({ eventType, occurredAt: now }) as unknown as ContactEventRecord,
				),
		findValuePathEmailSideEffectIntentsByContact: () => [],
		findSideEffectIntentByIdempotencyKey: () => undefined,
		upsertContactState: (state) => {
			upserts.push(state)
			states.set(state.contactId, state)
			return state
		},
		newId: (kind) => `${kind}-${upserts.length + 1}`,
	}
	const requestSync = vi.fn(async () => overrides.sync ?? 'requested')
	const run = (args: {
		ids: string[]
		consent: 'kit-only' | 'purchase'
		allowWrite?: boolean
	}) =>
		initContactStatesFromIds({
			repository,
			contactIds: args.ids,
			consent: args.consent,
			ruling: '3n3qidvgjksdl',
			allowWrite: args.allowWrite ?? false,
			now,
			syncEnabled: overrides.syncEnabled ?? true,
			kitIdentityFor: async (id) =>
				overrides.kit?.[id] ??
				(id.startsWith('kit')
					? { kitSubscriberId: `sub-${id}`, identityConflict: false }
					: { identityConflict: false }),
			hasBuyerFact: async (id) => (overrides.buyers ?? []).includes(id),
			requestSync,
		})
	return { run, upserts, requestSync }
}

describe('contact state init from an id file', () => {
	it('is a dry run by default: plans, writes nothing, asks for no sync', async () => {
		const h = harness()
		await expect(
			h.run({ ids: ['kit-buyer'], consent: 'kit-only' }),
		).resolves.toMatchObject({ mode: 'dry-run', counts: { planned: 1 } })
		expect(h.upserts).toEqual([])
		expect(h.requestSync).not.toHaveBeenCalled()
	})

	it('writes a customer state with the consent reason, never a value-path rationale, then syncs keyed by event id', async () => {
		const h = harness()
		const result = await h.run({
			ids: ['kit-buyer', 'kit-buyer'],
			consent: 'kit-only',
			allowWrite: true,
		})
		expect(result.counts).toEqual({ created: 1 })
		expect(h.upserts).toHaveLength(1)
		const [state] = h.upserts
		expect(state).toMatchObject({
			contactId: 'kit-buyer',
			lifecycle: 'customer',
			primaryBucket: 'unclear',
			humanReview: false,
			reviewSignals: [],
			optInAttribution: null,
			lastEventId: 'stale-state-init:3n3qidvgjksdl:kit-only',
		})
		expect(state!.rationale.join(' ')).toContain('Kit-consented buyer')
		expect(state!.rationale.join(' ')).not.toMatch(/Gate D|Value Path/i)
		expect(h.requestSync).toHaveBeenCalledWith(
			{ contactId: 'kit-buyer', reason: 'state-initialized' },
			{ eventId: 'stale-state-init:3n3qidvgjksdl:kit-only:kit-buyer' },
		)
	})

	it('kit-only refuses a buyer without a Kit identity; purchase admits it and records the reason', async () => {
		const contacts = [contact('plain-buyer')]
		const kitOnly = harness({ contacts, buyers: ['plain-buyer'] })
		await expect(
			kitOnly.run({ ids: ['plain-buyer'], consent: 'kit-only' }),
		).resolves.toMatchObject({ counts: { 'refused:no-kit-consent': 1 } })

		const purchase = harness({ contacts, buyers: ['plain-buyer'] })
		await purchase.run({
			ids: ['plain-buyer'],
			consent: 'purchase',
			allowWrite: true,
		})
		expect(purchase.upserts[0]).toMatchObject({
			lastEventId: stateInitEventId('3n3qidvgjksdl', 'purchase'),
		})
		expect(purchase.upserts[0]!.rationale.join(' ')).toContain(
			'consent reason purchase',
		)
	})

	it('purchase refuses a contact without a buyer fact', async () => {
		const h = harness({ contacts: [contact('kit-reader')] })
		await expect(
			h.run({ ids: ['kit-reader'], consent: 'purchase' }),
		).resolves.toMatchObject({ counts: { 'refused:no-buyer-fact': 1 } })
	})

	it('leaves stops, conflicts, human review and existing state untouched', async () => {
		const h = harness({
			contacts: [
				contact('kit-unsub'),
				contact('kit-bounce'),
				contact('kit-suppressed', { lifecycle: 'suppressed' }),
				contact('kit-review', { lifecycle: 'human-review' }),
				contact('kit-has-state'),
				contact('kit-review-state'),
				contact('kit-conflict'),
			],
			events: {
				'kit-unsub': ['contact.unsubscribed'],
				'kit-bounce': ['contact.bounced'],
			},
			states: {
				'kit-has-state': { lifecycle: 'classified' },
				'kit-review-state': { lifecycle: 'human-review' },
			},
			kit: { 'kit-conflict': { identityConflict: true } },
		})
		const result = await h.run({
			ids: [
				'kit-unsub',
				'kit-bounce',
				'kit-suppressed',
				'kit-review',
				'kit-has-state',
				'kit-review-state',
				'kit-conflict',
				'kit-missing',
			],
			consent: 'kit-only',
			allowWrite: true,
		})
		expect(result.counts).toEqual({
			'refused:unsubscribed': 1,
			'refused:bounced': 1,
			'refused:suppressed': 1,
			'refused:human-review': 1,
			'skipped:contact-state-exists': 1,
			'skipped:human-review': 1,
			'refused:identity-conflict': 1,
			'refused:contact-missing': 1,
		})
		expect(h.upserts).toEqual([])
		expect(h.requestSync).not.toHaveBeenCalled()
	})

	it('refuses to start a write while profile sync is off', async () => {
		const h = harness({ syncEnabled: false })
		await expect(
			h.run({ ids: ['kit-buyer'], consent: 'kit-only', allowWrite: true }),
		).rejects.toBeInstanceOf(StateInitSyncError)
		expect(h.upserts).toEqual([])
	})

	it.each(['off', 'failed'] as const)(
		'stops loudly at a sync that answers %s',
		async (sync) => {
			const h = harness({
				contacts: [contact('kit-a'), contact('kit-b')],
				sync,
			})
			await expect(
				h.run({ ids: ['kit-a', 'kit-b'], consent: 'kit-only', allowWrite: true }),
			).rejects.toThrow(`profile sync was ${sync}`)
			expect(h.upserts).toHaveLength(1)
		},
	)

	it('a re-run re-requests the sync for its own earlier writes, under the same event id', async () => {
		const h = harness({
			states: {
				'kit-buyer': {
					lifecycle: 'customer',
					lastEventId: 'stale-state-init:3n3qidvgjksdl:kit-only',
				},
			},
		})
		await expect(
			h.run({ ids: ['kit-buyer'], consent: 'kit-only' }),
		).resolves.toMatchObject({
			counts: { 'skipped:initialized-by-this-ruling': 1 },
		})
		await expect(
			h.run({ ids: ['kit-buyer'], consent: 'kit-only', allowWrite: true }),
		).resolves.toMatchObject({ counts: { resynced: 1 } })
		expect(h.upserts).toEqual([])
		expect(h.requestSync).toHaveBeenCalledWith(
			{ contactId: 'kit-buyer', reason: 'state-initialized' },
			{ eventId: 'stale-state-init:3n3qidvgjksdl:kit-only:kit-buyer' },
		)
	})

	it('requires a ruling id', async () => {
		const h = harness()
		await expect(
			initContactStatesFromIds({
				repository: {} as StateInitRepository,
				contactIds: [],
				consent: 'kit-only',
				ruling: '',
				allowWrite: false,
				now,
				syncEnabled: true,
				kitIdentityFor: async () => ({ identityConflict: false }),
				hasBuyerFact: async () => false,
				requestSync: h.requestSync,
			}),
		).rejects.toThrow('ruling id')
	})
})
