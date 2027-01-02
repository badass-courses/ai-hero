import { describe, expect, it, vi } from 'vitest'

import type { ContactPurchaseConsent } from './contact-consent'
import {
	initContactStatesFromIds,
	StateInitStopped,
	stateInitEventId,
	type PurchaseConsentStore,
	type StateInitRepository,
} from './contact-state-init-from-file'
import type { ContactEventRecord, ContactRecord, ContactState } from './types'

const now = '2026-12-03T20:30:00.000Z'
const RULING = '3n3qidvgjksdl'
const OURS = `stale-state-init:${RULING}:kit-only`
const SHA = 'a'.repeat(64)
const OTHER_SHA = 'b'.repeat(64)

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
		/** Contacts with verified purchase evidence (purchase mode). */
		buyers?: string[]
		receiverProved?: boolean
		/** A writer lands a state between our check and the transaction. */
		consentRaceFor?: string
		/** The consent row does not read back for this contact. */
		consentLostFor?: string
		/** AI_ContactConsent is not deployed. */
		schemaMissing?: boolean
		/** The proof evidenceFor returns now (default purchase-<id>). */
		purchaseIdFor?: string
		/** Runs inside the write, after both rows land. */
		afterInsert?: (contacts: Map<string, ContactRecord>) => void
		sync?: 'requested' | 'off' | 'failed'
		syncEnabled?: boolean
		/** Kit identity read count at which this contact gains a conflict. */
		conflictOnRead?: Record<string, number>
		/** Another writer lands a state for this contact just before our insert. */
		raceFor?: string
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
	const inserts: ContactState[] = []
	const consents = new Map<string, ContactPurchaseConsent>()
	const kitReads = new Map<string, number>()
	let ids = 0
	const purchase: PurchaseConsentStore = {
		evidenceFor: async (id) =>
			(overrides.buyers ?? []).includes(id)
				? {
						source: 'purchase' as const,
						productId: 'product-s00zs',
						purchaseId: overrides.purchaseIdFor ?? `purchase-${id}`,
						purchasedAt: '2026-11-04T10:00:00.000Z',
						userId: `user-${id}`,
						email: `${id}@example.test`,
					}
				: { refusal: 'no-verified-purchase' as const },
		// One transaction: both rows land, or neither does.
		insertStateWithConsentIfAbsent: async (state, consent) => {
			if (
				overrides.consentRaceFor === state.contactId &&
				!states.has(state.contactId)
			)
				states.set(state.contactId, {
					...state,
					id: 'their-state',
					lifecycle: 'classified',
					lastEventId: 'their-event',
				})
			if (overrides.schemaMissing) return { refusal: 'consent-schema-missing' }
			if (states.has(state.contactId) || consents.has(state.contactId))
				return { inserted: false }
			inserts.push(state)
			states.set(state.contactId, state)
			consents.set(state.contactId, consent)
			overrides.afterInsert?.(contacts)
			return { inserted: true }
		},
		schemaReady: async () =>
			overrides.schemaMissing ? { refusal: 'consent-schema-missing' } : true,
		readPair: async (id) => {
			const state = states.get(id)
			const consent =
				overrides.consentLostFor === id ? undefined : consents.get(id)
			return {
				...(state ? { state: { id: state.id, lastEventId: state.lastEventId } } : {}),
				...(consent ? { consent } : {}),
			}
		},
		receiverProved: overrides.receiverProved ?? true,
	}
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
		insertContactStateIfAbsent: (state) => {
			if (overrides.raceFor === state.contactId && !states.has(state.contactId))
				states.set(state.contactId, {
					...state,
					id: 'their-state',
					lifecycle: 'classified',
					lastEventId: 'their-event',
				})
			const existing = states.get(state.contactId)
			if (existing) return existing
			inserts.push(state)
			states.set(state.contactId, state)
			return state
		},
		newId: (kind) => `${kind}-${++ids}`,
	}
	const requestSync = vi.fn(async () => overrides.sync ?? 'requested')
	const run = (args: {
		ids: string[]
		consent?: 'kit-only' | 'purchase'
		allowWrite?: boolean
		expect?: { planned: number; inputSha256: string } | null
		inputSha256?: string
	}) =>
		initContactStatesFromIds({
			repository,
			contactIds: args.ids,
			consent: args.consent ?? 'kit-only',
			ruling: RULING,
			allowWrite: args.allowWrite ?? false,
			expect:
				args.expect === null
					? undefined
					: (args.expect ?? { planned: new Set(args.ids).size, inputSha256: SHA }),
			inputSha256: args.inputSha256 ?? SHA,
			now,
			syncEnabled: overrides.syncEnabled ?? true,
			kitIdentityFor: async (id) => {
				const read = (kitReads.get(id) ?? 0) + 1
				kitReads.set(id, read)
				if (read >= (overrides.conflictOnRead?.[id] ?? Infinity))
					return { kitSubscriberId: `sub-${id}`, identityConflict: true }
				return (
					overrides.kit?.[id] ??
					(id.startsWith('kit')
						? { kitSubscriberId: `sub-${id}`, identityConflict: false }
						: { identityConflict: false })
				)
			},
			purchase,
			requestSync,
		})
	const stopped = async (promise: Promise<unknown>) => {
		const error = await promise.then(
			() => undefined,
			(e: unknown) => e,
		)
		expect(error).toBeInstanceOf(StateInitStopped)
		return error as StateInitStopped
	}
	return { run, inserts, states, consents, contacts, requestSync, stopped }
}

describe('contact state init from an id file', () => {
	it('is a dry run by default: plans, writes nothing, asks for no sync', async () => {
		const h = harness()
		await expect(
			h.run({ ids: ['kit-buyer'], expect: null }),
		).resolves.toMatchObject({
			mode: 'dry-run',
			inputSha256: SHA,
			counts: { planned: 1 },
		})
		expect(h.inserts).toEqual([])
		expect(h.requestSync).not.toHaveBeenCalled()
	})

	it('writes a customer state with the consent reason, never a value-path rationale, then syncs keyed by event id', async () => {
		const h = harness()
		const result = await h.run({
			ids: ['kit-buyer', 'kit-buyer'],
			allowWrite: true,
		})
		expect(result.counts).toEqual({ created: 1 })
		expect(h.inserts).toHaveLength(1)
		const [state] = h.inserts
		expect(state).toMatchObject({
			contactId: 'kit-buyer',
			lifecycle: 'customer',
			primaryBucket: 'unclear',
			humanReview: false,
			reviewSignals: [],
			optInAttribution: null,
			lastEventId: OURS,
		})
		expect(state!.rationale.join(' ')).toContain('Kit-consented buyer')
		expect(state!.rationale.join(' ')).not.toMatch(/Gate D|Value Path/i)
		expect(h.requestSync).toHaveBeenCalledWith(
			{ contactId: 'kit-buyer', reason: 'state-initialized' },
			{ eventId: `${OURS}:kit-buyer` },
		)
	})

	it('kit-only refuses a buyer without a Kit identity', async () => {
		const h = harness({
			contacts: [contact('plain-buyer')],
			buyers: ['plain-buyer'],
		})
		await expect(
			h.run({ ids: ['plain-buyer'], expect: null }),
		).resolves.toMatchObject({ counts: { 'refused:no-kit-consent': 1 } })
	})

	it('kit-only resume re-checks standing: an unsubscribe after the write stops the rerun', async () => {
		const events: Record<string, string[]> = {}
		const h = harness({ events })
		await h.run({ ids: ['kit-buyer'], allowWrite: true })
		events['kit-buyer'] = ['contact.unsubscribed']
		const stop = await h.stopped(h.run({ ids: ['kit-buyer'], allowWrite: true }))
		expect(stop.kind).toBe('guard')
		expect(stop.receipt.counts).toEqual({ 'refused:unsubscribed': 1 })
		expect(h.requestSync).toHaveBeenCalledTimes(1)
	})

	describe('purchase mode (ruling 3n3ql6tzzof5s)', () => {
		const PURCHASE = stateInitEventId(RULING, 'purchase')
		const buyer = () => contact('plain-buyer', { userId: 'user-plain-buyer' })

		it('writes the state and its consent record together, reads both back, then syncs once', async () => {
			const h = harness({ contacts: [buyer()], buyers: ['plain-buyer'] })
			await expect(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true }),
			).resolves.toMatchObject({ counts: { created: 1 } })
			expect(h.inserts[0]).toMatchObject({
				lastEventId: PURCHASE,
				lifecycle: 'customer',
				optInAttribution: null,
			})
			expect(h.inserts[0]!.rationale.join(' ')).toContain(
				'consent basis purchase',
			)
			expect(h.consents.get('plain-buyer')).toEqual({
				id: expect.any(String),
				contactId: 'plain-buyer',
				basis: 'purchase',
				source: 'purchase',
				productId: 'product-s00zs',
				purchaseId: 'purchase-plain-buyer',
				purchasedAt: '2026-11-04T10:00:00.000Z',
				userId: 'user-plain-buyer',
				email: 'plain-buyer@example.test',
				stateEventId: PURCHASE,
				recordedAt: now,
			})
			expect(h.requestSync).toHaveBeenCalledTimes(1)
			expect(h.requestSync).toHaveBeenCalledWith(
				{ contactId: 'plain-buyer', reason: 'state-initialized' },
				{ eventId: `${PURCHASE}:plain-buyer` },
			)
		})

		it('refuses a contact without verified, bound purchase evidence', async () => {
			const h = harness({ contacts: [buyer()] })
			await expect(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', expect: null }),
			).resolves.toMatchObject({
				counts: { 'refused:no-verified-purchase': 1 },
			})
		})

		it('plans but refuses to write until the drovr receiver is proved', async () => {
			const h = harness({
				contacts: [buyer()],
				buyers: ['plain-buyer'],
				receiverProved: false,
			})
			await expect(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', expect: null }),
			).resolves.toMatchObject({ counts: { planned: 1 } })
			const stop = await h.stopped(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true }),
			)
			expect(stop.kind).toBe('guard')
			expect(stop.message).toContain('drovr receiver')
			expect(h.inserts).toEqual([])
			expect(h.consents.size).toBe(0)
		})

		it('a concurrent state wins: neither row is written, nothing synced, run stops', async () => {
			const h = harness({
				contacts: [buyer()],
				buyers: ['plain-buyer'],
				consentRaceFor: 'plain-buyer',
			})
			const stop = await h.stopped(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true }),
			)
			expect(stop.kind).toBe('drift')
			expect(h.states.get('plain-buyer')).toMatchObject({ id: 'their-state' })
			expect(h.consents.size).toBe(0)
			expect(h.requestSync).not.toHaveBeenCalled()
		})

		it('does not sync when the consent record does not read back', async () => {
			const h = harness({
				contacts: [buyer()],
				buyers: ['plain-buyer'],
				consentLostFor: 'plain-buyer',
			})
			const stop = await h.stopped(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true }),
			)
			expect(stop.kind).toBe('readback')
			expect(stop.receipt.counts).toEqual({
				'refused:consent-record-missing': 1,
			})
			expect(h.requestSync).not.toHaveBeenCalled()
		})

		it('a rerun writes no duplicate: it verifies its own rows and resyncs under the same event id', async () => {
			const h = harness({ contacts: [buyer()], buyers: ['plain-buyer'] })
			await h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true })
			await expect(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true }),
			).resolves.toMatchObject({ counts: { resynced: 1 } })
			expect(h.inserts).toHaveLength(1)
			expect(h.consents.size).toBe(1)
			expect(
				(h.requestSync.mock.calls as unknown as [unknown, unknown][]).map(
					(call) => call[1],
				),
			).toEqual([
				{ eventId: `${PURCHASE}:plain-buyer` },
				{ eventId: `${PURCHASE}:plain-buyer` },
			])
		})

		it('a rerun over an own state whose consent row is gone stops before any write or sync', async () => {
			const h = harness({
				contacts: [buyer()],
				buyers: ['plain-buyer'],
				states: {
					'plain-buyer': { lifecycle: 'customer', lastEventId: PURCHASE },
				},
			})
			const stop = await h.stopped(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true }),
			)
			expect(stop.kind).toBe('guard')
			expect(stop.receipt.counts).toEqual({ 'refused:consent-record-missing': 1 })
			expect(h.requestSync).not.toHaveBeenCalled()
		})

		it.each([
			[
				'the address changed',
				(h: ReturnType<typeof harness>) =>
					h.contacts.set('plain-buyer', {
						...buyer(),
						email: 'someone-else@example.test',
					}),
				'consent-identity-changed',
			],
			[
				'the user link changed',
				(h: ReturnType<typeof harness>) =>
					h.contacts.set('plain-buyer', { ...buyer(), userId: 'user-other' }),
				'consent-identity-changed',
			],
			[
				'the purchase was refunded',
				(h: ReturnType<typeof harness>, o: { buyers: string[] }) =>
					o.buyers.splice(0),
				'no-verified-purchase',
			],
			[
				'the recorded purchase is no longer the proof',
				(_: ReturnType<typeof harness>, o: { purchaseIdFor?: string }) => {
					o.purchaseIdFor = 'purchase-later'
				},
				'consent-evidence-changed',
			],
			[
				'the contact unsubscribed',
				(_: ReturnType<typeof harness>, o: { events: Record<string, string[]> }) => {
					o.events['plain-buyer'] = ['contact.unsubscribed']
				},
				'unsubscribed',
			],
		] as const)(
			'resume re-checks standing and the bound purchase: stops when %s',
			async (_, change, reason) => {
				const options = {
					contacts: [buyer()],
					buyers: ['plain-buyer'],
					events: {} as Record<string, string[]>,
				} as Parameters<typeof harness>[0] & {
					buyers: string[]
					events: Record<string, string[]>
				}
				const h = harness(options)
				await h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true })
				;(change as (h: unknown, o: unknown) => void)(h, options)
				const stop = await h.stopped(
					h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true }),
				)
				expect(stop.kind).toBe('guard')
				expect(stop.receipt.counts).toEqual({ [`refused:${reason}`]: 1 })
				expect(h.requestSync).toHaveBeenCalledTimes(1)
				expect(h.inserts).toHaveLength(1)
			},
		)

		it('does not sync when the address changes between the write and its read-back', async () => {
			const h = harness({
				contacts: [buyer()],
				buyers: ['plain-buyer'],
				afterInsert: (contacts) =>
					contacts.set('plain-buyer', {
						...buyer(),
						email: 'someone-else@example.test',
					}),
			})
			const stop = await h.stopped(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true }),
			)
			expect(stop.kind).toBe('readback')
			expect(stop.reason).toBe('consent-identity-changed')
			expect(h.requestSync).not.toHaveBeenCalled()
		})

		it('refuses with a structured reason when the consent table is not deployed', async () => {
			const h = harness({
				contacts: [buyer()],
				buyers: ['plain-buyer'],
				schemaMissing: true,
			})
			const stop = await h.stopped(
				h.run({ ids: ['plain-buyer'], consent: 'purchase', allowWrite: true }),
			)
			expect(stop.kind).toBe('guard')
			expect(stop.reason).toBe('consent-schema-missing')
			expect(h.inserts).toEqual([])
			expect(h.requestSync).not.toHaveBeenCalled()
		})

		it('writes nothing but the state and its consent row (no event, intent or journey entry)', async () => {
			const h = harness({ contacts: [buyer()], buyers: ['plain-buyer'] })
			const calls: string[] = []
			const run = initContactStatesFromIds({
				repository: new Proxy({} as StateInitRepository, {
					get: (_, name: string) => {
						calls.push(name)
						return {
							findContactById: () => buyer(),
							findCurrentContactState: () => h.states.get('plain-buyer'),
							findContactEventsByType: () => [],
							findValuePathEmailSideEffectIntentsByContact: () => [],
							newId: (kind: string) => `${kind}-x`,
						}[name]
					},
				}),
				contactIds: ['plain-buyer'],
				consent: 'purchase',
				ruling: RULING,
				allowWrite: true,
				expect: { planned: 1, inputSha256: SHA },
				inputSha256: SHA,
				now,
				syncEnabled: true,
				kitIdentityFor: async () => ({ identityConflict: false }),
				purchase: {
					evidenceFor: async () => ({
						source: 'purchase',
						productId: 'p',
						purchaseId: 'x',
						purchasedAt: now,
						userId: 'user-plain-buyer',
						email: 'plain-buyer@example.test',
					}),
					insertStateWithConsentIfAbsent: async (state, consent) => {
						h.states.set(state.contactId, state)
						h.consents.set(state.contactId, consent)
						return { inserted: true }
					},
					schemaReady: async () => true,
					readPair: async (id) => ({
						state: h.states.get(id),
						consent: h.consents.get(id),
					}),
					receiverProved: true,
				},
				requestSync: h.requestSync,
			})
			await expect(run).resolves.toMatchObject({ counts: { created: 1 } })
			expect(new Set(calls)).toEqual(
				new Set([
					'findContactById',
					'findCurrentContactState',
					'findContactEventsByType',
					'findValuePathEmailSideEffectIntentsByContact',
					'newId',
				]),
			)
		})
	})

	it('dry-runs stops, conflicts, human review and existing state as refused or skipped', async () => {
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
			expect: null,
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
		expect(h.inserts).toEqual([])
	})

	describe('the prewrite guard (nothing written when it fails)', () => {
		it('needs the reviewed plan to write', async () => {
			const h = harness()
			const stop = await h.stopped(
				h.run({ ids: ['kit-buyer'], allowWrite: true, expect: null }),
			)
			expect(stop.kind).toBe('guard')
			expect(h.inserts).toEqual([])
			expect(h.requestSync).not.toHaveBeenCalled()
		})

		it('refuses a different file with the same count', async () => {
			const h = harness({ contacts: [contact('kit-a'), contact('kit-b')] })
			const stop = await h.stopped(
				h.run({
					ids: ['kit-b'],
					allowWrite: true,
					expect: { planned: 1, inputSha256: SHA },
					inputSha256: OTHER_SHA,
				}),
			)
			expect(stop).toMatchObject({ kind: 'guard' })
			expect(stop.message).toContain('sha256')
			expect(h.inserts).toEqual([])
		})

		it('refuses a planned count that differs from the reviewed one', async () => {
			const h = harness({ contacts: [contact('kit-a'), contact('kit-b')] })
			const stop = await h.stopped(
				h.run({
					ids: ['kit-a', 'kit-b'],
					allowWrite: true,
					expect: { planned: 3, inputSha256: SHA },
				}),
			)
			expect(stop.message).toContain('planned 2, reviewed 3')
			expect(h.inserts).toEqual([])
		})

		it('refuses a file holding any contact that is not planned, with a receipt', async () => {
			const h = harness({
				contacts: [contact('kit-a'), contact('kit-unsub')],
				events: { 'kit-unsub': ['contact.unsubscribed'] },
			})
			const stop = await h.stopped(
				h.run({
					ids: ['kit-a', 'kit-unsub'],
					allowWrite: true,
					expect: { planned: 1, inputSha256: SHA },
				}),
			)
			expect(stop.kind).toBe('guard')
			expect(stop.receipt.counts).toEqual({
				planned: 1,
				'refused:unsubscribed': 1,
			})
			expect(h.inserts).toEqual([])
		})

		it('refuses to start while profile sync is off', async () => {
			const h = harness({ syncEnabled: false })
			const stop = await h.stopped(
				h.run({ ids: ['kit-buyer'], allowWrite: true }),
			)
			expect(stop.kind).toBe('guard')
			expect(h.inserts).toEqual([])
		})
	})

	it('fails on drift after the guard, without writing or syncing that contact, and keeps the partial receipt', async () => {
		const h = harness({
			contacts: [contact('kit-a'), contact('kit-b'), contact('kit-c')],
			// kit-b gains an identity conflict between the plan and its write.
			conflictOnRead: { 'kit-b': 2 },
		})
		const stop = await h.stopped(
			h.run({ ids: ['kit-a', 'kit-b', 'kit-c'], allowWrite: true }),
		)
		expect(stop.kind).toBe('drift')
		expect(stop.receipt.counts).toEqual({
			created: 1,
			'refused:identity-conflict': 1,
		})
		expect(h.inserts.map((s) => s.contactId)).toEqual(['kit-a'])
		expect(h.requestSync).toHaveBeenCalledTimes(1)
		expect(h.requestSync).not.toHaveBeenCalledWith(
			expect.objectContaining({ contactId: 'kit-b' }),
			expect.anything(),
		)
	})

	it('never overwrites a state a concurrent writer created, and sends no sync for it', async () => {
		const h = harness({ raceFor: 'kit-buyer' })
		const stop = await h.stopped(
			h.run({ ids: ['kit-buyer'], allowWrite: true }),
		)
		expect(stop.kind).toBe('drift')
		expect(stop.receipt.counts).toEqual({ 'skipped:concurrent-state': 1 })
		expect(h.inserts).toEqual([])
		expect(h.states.get('kit-buyer')).toMatchObject({
			id: 'their-state',
			lifecycle: 'classified',
			lastEventId: 'their-event',
		})
		expect(h.requestSync).not.toHaveBeenCalled()
	})

	it.each(['off', 'failed'] as const)(
		'stops loudly at a sync that answers %s, naming the written contact',
		async (sync) => {
			const h = harness({
				contacts: [contact('kit-a'), contact('kit-b')],
				sync,
			})
			const stop = await h.stopped(
				h.run({ ids: ['kit-a', 'kit-b'], allowWrite: true }),
			)
			expect(stop.kind).toBe('sync')
			expect(stop.message).toContain(`profile sync was ${sync}`)
			expect(stop.receipt.counts).toEqual({ [`refused:written-sync-${sync}`]: 1 })
			expect(h.inserts.map((s) => s.contactId)).toEqual(['kit-a'])
		},
	)

	it('resumes: the same reviewed plan passes the guard after a partial run and resyncs its own writes', async () => {
		const h = harness({
			contacts: [contact('kit-a'), contact('kit-b')],
			states: { 'kit-a': { lifecycle: 'customer', lastEventId: OURS } },
		})
		await expect(
			h.run({ ids: ['kit-a', 'kit-b'], expect: null }),
		).resolves.toMatchObject({
			counts: { 'skipped:initialized-by-this-ruling': 1, planned: 1 },
		})
		await expect(
			h.run({ ids: ['kit-a', 'kit-b'], allowWrite: true }),
		).resolves.toMatchObject({ counts: { resynced: 1, created: 1 } })
		expect(h.inserts.map((s) => s.contactId)).toEqual(['kit-b'])
		expect(h.requestSync).toHaveBeenCalledWith(
			{ contactId: 'kit-a', reason: 'state-initialized' },
			{ eventId: `${OURS}:kit-a` },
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
				inputSha256: SHA,
				now,
				syncEnabled: true,
				kitIdentityFor: async () => ({ identityConflict: false }),
				requestSync: h.requestSync,
			}),
		).rejects.toThrow('ruling id')
	})
})
