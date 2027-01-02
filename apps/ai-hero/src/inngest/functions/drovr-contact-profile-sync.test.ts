import { describe, expect, it, vi } from 'vitest'

import type { ContactProfileSnapshot } from '@/lib/subscriber-marketing/drovr-contact-profile-sync'

import {
	contactSyncStarterRequests,
	contactSyncRetryRequest,
} from '@/lib/subscriber-marketing/contact-sync-straggler-retry'
import {
	contactProfileContentHash,
	runContactProfileSync,
} from '@/lib/subscriber-marketing/drovr-contact-profile-sync'
import { createMemoryContactProfileVersionStore } from '@/lib/subscriber-marketing/contact-profile-version'
import type { DeferredDrovrEvent } from '@/lib/subscriber-marketing/drovr-shadow-delivery'
import type { DrovrShadowEvent } from '@/lib/subscriber-marketing/drovr-shadow-emitter'

const now = Date.parse('2026-09-27T12:00:00.000Z')

const snapshot: ContactProfileSnapshot = {
	occurredAt: '2026-09-26T17:00:00.000Z',
	profile: { email: 'learner@example.test', firstName: 'Ada', holds: [] },
	links: [],
	offers: [],
}

function harness(
	overrides: {
		env?: Record<string, string>
		contactId?: string
		valuePathSlug?: string
		snapshot?: ContactProfileSnapshot | undefined
		delivered?:
			| {
					accepted: number
					rejected: number
					deferred?: DeferredDrovrEvent[]
			  }
			| 'not-configured'
		onSendingJourney?: boolean
		hasBuyerFact?: boolean
		reason?: import('@/inngest/events/drovr').DrovrContactProfileSyncRequested['data']['reason']
		acknowledged?: boolean
		acknowledgedAt?: string | null
	} = {},
) {
	const order: string[] = []
	const sent: { id: string; payload: unknown }[] = []
	const step = {
		run: vi.fn(async (id: string, callback: () => Promise<unknown>) => {
			order.push(id)
			return callback()
		}),
		sendEvent: vi.fn(async (id: string, payload: unknown) => {
			order.push(id)
			sent.push({ id, payload })
		}),
	}
	const readSnapshot = vi.fn(async () =>
		'snapshot' in overrides ? overrides.snapshot : snapshot,
	)
	const versionFor = vi.fn(async () => ({
		profileVersion: 4,
		since: '2026-09-26T16:00:00.000Z',
		acknowledged: overrides.acknowledged ?? false,
		acknowledgedAt: overrides.acknowledgedAt ?? null,
	}))
	const acknowledge = vi.fn(async () => {})
	const deliver = vi.fn(async (_events: DrovrShadowEvent[]) =>
		'delivered' in overrides
			? overrides.delivered!
			: { accepted: 1, rejected: 0 },
	)
	const ownedPath = vi.fn(async () => 'ai-hero-skills-workflow')
	const onSendingJourney = vi.fn(async () => overrides.onSendingJourney ?? true)
	const birth = vi.fn(async () => {})
	const run = () =>
		runContactProfileSync({
			event: {
				data: {
					contactId: overrides.contactId ?? 'contact-1',
					reason: overrides.reason ?? 'journey-entered',
					...('valuePathSlug' in overrides
						? overrides.valuePathSlug
							? { valuePathSlug: overrides.valuePathSlug }
							: {}
						: { valuePathSlug: 'ai-hero-skills-workflow' }),
				},
			},
			step,
			env: overrides.env ?? { AIH_DROVR_PROFILE_SYNC: 'true' },
			readSnapshot,
			versionFor,
			deliver,
			ownedPath,
			onSendingJourney,
			hasBuyerFact: async () => overrides.hasBuyerFact ?? false,
			now: () => now,
			birth,
			acknowledge,
		})
	return {
		sent,
		birth,
		acknowledge,
		run,
		step,
		readSnapshot,
		versionFor,
		deliver,
		ownedPath,
		onSendingJourney,
		order,
	}
}

describe('drovr contact profile sync function', () => {
	it.each([
		{ accepted: 0, rejected: 1 },
		{ accepted: 0, rejected: 0 },
		'not-configured' as const,
	])(
		'returns a receipt for an unaccepted admission profile before journey ownership: %j',
		async (delivered) => {
			const h = harness({
				reason: 'skills-admission',
				onSendingJourney: false,
				acknowledged: true,
				delivered,
			})
			await expect(h.run()).resolves.toMatchObject({ status: 'skipped' })
			expect(h.acknowledge).not.toHaveBeenCalled()
			h.deliver.mockResolvedValueOnce({ accepted: 1, rejected: 0 })
			await expect(h.run()).resolves.toMatchObject({
				status: 'sent',
				accepted: 1,
			})
			expect(h.deliver.mock.calls[0]).toEqual(h.deliver.mock.calls[1])
			expect(h.deliver.mock.calls[0]![0]).toEqual([
				expect.objectContaining({
					type: 'contact.profile.updated',
					payload: expect.objectContaining({ email: snapshot.profile.email }),
				}),
			])
		},
	)

	// The admission exception must not turn another writer's skipped,
	// deferred or already-acknowledged sync into a profile push.
	it.each([
		'journey-entered',
		'offer-issued',
		'kit-identity-linked',
		'contact-resubscribed',
		'state-initialized',
		'reconcile',
		'restatement-due',
	] as const)(
		'preserves scope, replay and refusal outcomes for %s',
		async (reason) => {
			const outside = harness({ reason, onSendingJourney: false })
			expect(await outside.run()).toEqual({
				status: 'skipped',
				reason: 'no-sending-journey',
			})
			expect(outside.deliver).not.toHaveBeenCalled()
			const replay = harness({
				reason,
				acknowledged: true,
				acknowledgedAt: new Date(now).toISOString(),
			})
			expect((await replay.run()).status).toBe(
				reason === 'restatement-due' ? 'sent' : 'skipped',
			)
			const refused = harness({
				reason,
				delivered: { accepted: 0, rejected: 1 },
			})
			expect(await refused.run()).toEqual({
				status: 'skipped',
				reason: 'drovr-rejected',
			})
			expect(refused.acknowledge).not.toHaveBeenCalled()
			const deferred = harness({ reason })
			deferred.deliver.mockImplementationOnce(async (events) => ({
				accepted: 0,
				rejected: 0,
				deferred: events.map((event) => ({
					event,
					reason: 'event-not-live' as const,
				})),
			}))
			expect(await deferred.run()).toMatchObject({
				status: 'deferred',
				reason: 'event-not-live',
			})
			expect(deferred.step.sendEvent).toHaveBeenCalledOnce()
			expect(deferred.acknowledge).not.toHaveBeenCalled()
		},
	)

	it('does nothing at all while the flag is off', async () => {
		const h = harness({ env: {} })
		await expect(h.run()).resolves.toEqual({
			status: 'skipped',
			reason: 'AIH_DROVR_PROFILE_SYNC is not set',
		})
		expect(h.readSnapshot).not.toHaveBeenCalled()
		expect(h.step.run).not.toHaveBeenCalled()
		expect(h.deliver).not.toHaveBeenCalled()
	})

	it('never profiles a synthetic test principal', async () => {
		const h = harness({ contactId: 'synthetic_abc' })
		await expect(h.run()).resolves.toEqual({
			status: 'skipped',
			reason: 'synthetic-principal',
		})
		expect(h.readSnapshot).not.toHaveBeenCalled()
	})

	it('still skips a contact with neither a sending journey nor buyer facts', async () => {
		const h = harness({ onSendingJourney: false })
		await expect(h.run()).resolves.toEqual({
			status: 'skipped',
			reason: 'no-sending-journey',
		})
		expect(h.onSendingJourney).toHaveBeenCalledWith('contact-1')
		expect(h.order).toEqual(['sending-journey', 'buyer-fact'])
		expect(h.readSnapshot).not.toHaveBeenCalled()
		expect(h.versionFor).not.toHaveBeenCalled()
		expect(h.deliver).not.toHaveBeenCalled()
	})

	it('does not send or acknowledge unrelated offers during admission', async () => {
		const h = harness({
			reason: 'skills-admission',
			snapshot: {
				...snapshot,
				offers: [
					{
						journeyId: 'crash-course-evergreen-offer',
						couponId: 'coupon-1',
						variables: {},
					},
				],
			},
		})
		await expect(h.run()).resolves.toMatchObject({
			status: 'sent',
			accepted: 1,
			offers: 0,
		})
		expect(h.deliver.mock.calls[0]![0]).toHaveLength(1)
		expect(h.acknowledge).not.toHaveBeenCalled()
	})

	it('sends only the unchanged email-bearing profile for a fact holder without a journey', async () => {
		const h = harness({
			onSendingJourney: false,
			hasBuyerFact: true,
			snapshot: {
				...snapshot,
				offers: [
					{
						journeyId: 'crash-course-evergreen-offer',
						couponId: 'coupon-1',
						variables: {},
					},
				],
			},
		})
		await expect(h.run()).resolves.toMatchObject({
			status: 'sent',
			links: 0,
			offers: 0,
		})
		expect(h.ownedPath).not.toHaveBeenCalled()
		expect(h.readSnapshot).toHaveBeenCalledWith({
			contactId: 'contact-1',
			valuePathSlug: undefined,
		})
		expect(h.deliver).toHaveBeenCalledWith([
			expect.objectContaining({
				type: 'contact.profile.updated',
				idempotencyKey: 'profile:contact-1:4',
				payload: { profileVersion: 4, ...snapshot.profile },
			}),
		])
	})

	it('names a buyer-only profile without marketing state no-marketing-state, still held', async () => {
		const stateless: ContactProfileSnapshot = {
			...snapshot,
			noMarketingState: true,
			profile: { ...snapshot.profile, holds: ['stale-state'] },
		}
		const h = harness({
			onSendingJourney: false,
			hasBuyerFact: true,
			snapshot: stateless,
		})
		await expect(h.run()).resolves.toMatchObject({ status: 'sent' })
		expect(h.deliver).toHaveBeenCalledWith([
			expect.objectContaining({
				type: 'contact.profile.updated',
				payload: {
					profileVersion: 4,
					...snapshot.profile,
					holds: ['no-marketing-state'],
				},
			}),
		])
	})

	it('keeps stale-state for a classified-then-stale buyer and for any journey contact', async () => {
		const stale: ContactProfileSnapshot = {
			...snapshot,
			profile: { ...snapshot.profile, holds: ['stale-state'] },
		}
		const buyer = harness({
			onSendingJourney: false,
			hasBuyerFact: true,
			snapshot: stale,
		})
		await buyer.run()
		const journey = harness({
			snapshot: { ...stale, noMarketingState: true },
		})
		await journey.run()
		for (const h of [buyer, journey]) {
			expect(h.deliver).toHaveBeenCalledWith([
				expect.objectContaining({
					type: 'contact.profile.updated',
					payload: expect.objectContaining({ holds: ['stale-state'] }),
				}),
			])
		}
	})

	it.each([
		{
			snapshot: { ...snapshot, unsubscribed: true as const },
			reason: 'unsubscribed-held',
		},
		{
			snapshot: { ...snapshot, profile: { ...snapshot.profile, email: '' } },
			reason: 'contact-email-missing',
		},
	])(
		'preserves $reason for a fact holder without a journey',
		async ({ snapshot, reason }) => {
			const h = harness({
				onSendingJourney: false,
				hasBuyerFact: true,
				snapshot,
			})
			await expect(h.run()).resolves.toEqual({ status: 'skipped', reason })
			expect(h.deliver).not.toHaveBeenCalled()
			expect(h.birth).not.toHaveBeenCalled()
		},
	)

	it.each([false, true])(
		'refused as event-not-live preserves scope and wire shape (ownership enabled: %s)',
		async (owned) => {
			// Contract §4: nothing was recorded and the key is unconsumed, so the
			// same event is retried unchanged; §3: it does not hold the watermark.
			const profileEvent = {
				tenantId: 'org-aihero' as const,
				contactId: 'contact-1',
				journeyId: 'contact-directory' as const,
				type: 'contact.profile.updated' as const,
				occurredAt: '2026-09-26T16:00:00.000Z',
				idempotencyKey: 'profile:contact-1:4',
			}
			const deferred: DeferredDrovrEvent[] = [
				{ event: profileEvent, reason: 'event-not-live' },
			]
			const h = harness({
				delivered: { accepted: 0, rejected: 0, deferred },
				env: {
					AIH_DROVR_PROFILE_SYNC: 'true',
					...(owned ? { AIH_DROVR_STRAGGLER_OWNER: 'true' } : {}),
				},
			})
			await expect(h.run()).resolves.toEqual({
				status: 'deferred',
				reason: 'event-not-live',
				profileVersion: 4,
				deferred: 1,
			})
			expect(h.sent).toEqual([
				{
					id: 'defer-refused',
					// OFF retains the legacy object; ON emits a marked array.
					// Nothing was rejected, so this retry may vouch for version 4.
					payload: owned
						? contactSyncStarterRequests(deferred, now, {
								contactId: 'contact-1',
								profileVersion: 4,
							})
						: contactSyncRetryRequest(deferred, 1, now, {
								contactId: 'contact-1',
								profileVersion: 4,
							}),
				},
			])
			const payload = h.sent[0]!.payload
			expect(Array.isArray(payload)).toBe(owned)
			const request = owned
				? (payload as ReturnType<typeof contactSyncStarterRequests>)[0]!
				: (payload as ReturnType<typeof contactSyncRetryRequest>)
			expect(request.data).toEqual({
				items: deferred,
				attempt: 1,
				acknowledge: { contactId: 'contact-1', profileVersion: 4 },
				...(owned ? { stragglerOwner: { protocol: 1, startedAt: now } } : {}),
			})
			// That actor exists, it is on v1: never a birth.
			expect(h.birth).not.toHaveBeenCalled()
		},
	)

	it('refused as cold-start-unhandled: births the directory actor, then pushes again and answers sent', async () => {
		const profileEvent = {
			tenantId: 'org-aihero' as const,
			contactId: 'contact-1',
			journeyId: 'contact-directory' as const,
			type: 'contact.profile.updated' as const,
			occurredAt: '2026-09-26T16:00:00.000Z',
			idempotencyKey: 'profile:contact-1:4',
		}
		const cold: DeferredDrovrEvent[] = [
			{ event: profileEvent, reason: 'cold-start-unhandled' },
		]
		const h = harness()
		h.deliver
			.mockResolvedValueOnce({ accepted: 0, rejected: 0, deferred: cold })
			.mockResolvedValueOnce({ accepted: 1, rejected: 0 })
		await expect(h.run()).resolves.toMatchObject({
			status: 'sent',
			profileVersion: 4,
			accepted: 1,
		})
		expect(h.birth).toHaveBeenCalledWith(['contact-1'])
		expect(h.deliver).toHaveBeenNthCalledWith(2, [profileEvent])
		expect(h.order.slice(-4)).toEqual([
			'deliver-profile',
			'birth-directory',
			'redeliver-after-birth',
			'acknowledge-version',
		])
		expect(h.sent).toEqual([])
	})

	it('pushes nothing for a contact with no email (drovr would ignore it as malformed)', async () => {
		// Contract §2 wants a non-empty email; with no profile drovr falls
		// back to live personalize, which holds the contact.
		const h = harness({
			snapshot: {
				...snapshot,
				profile: {
					email: '',
					firstName: null,
					holds: ['contact-email-missing'],
				},
			},
		})
		await expect(h.run()).resolves.toEqual({
			status: 'skipped',
			reason: 'contact-email-missing',
		})
		expect(h.versionFor).not.toHaveBeenCalled()
		expect(h.deliver).not.toHaveBeenCalled()
	})

	it('a live writer skips an unchanged version drovr already acknowledged', async () => {
		// The hawk (2026-09-27): signup, owner assignment and the like each
		// re-pushed the same version; drovr deduped them, 2–4× the calls.
		for (const reason of ['journey-entered', 'offer-issued'] as const) {
			const h = harness({ reason, acknowledged: true })
			await expect(h.run()).resolves.toEqual({
				status: 'skipped',
				reason: 'unchanged',
			})
			expect(h.deliver).not.toHaveBeenCalled()
		}
	})

	it.each([0, 7 * 86400000, 60 * 86400000 - 1, -86400000])(
		'reconcile skips an acknowledgement %i ms old',
		async (age) => {
			const h = harness({
				reason: 'reconcile',
				acknowledged: true,
				acknowledgedAt: new Date(now - age).toISOString(),
			})
			await expect(h.run()).resolves.toEqual({
				status: 'skipped',
				reason: 'unchanged',
			})
			expect(h.deliver).not.toHaveBeenCalled()
			expect(h.acknowledge).not.toHaveBeenCalled()
		},
	)

	it.each([60 * 86400000, 61 * 86400000, null])(
		'reconcile re-states only the profile with an acknowledgement %s ms old',
		async (age) => {
			const h = harness({
				reason: 'reconcile',
				acknowledged: true,
				acknowledgedAt: age === null ? null : new Date(now - age).toISOString(),
				snapshot: {
					...snapshot,
					links: [
						{
							journeyId: 'value-path-skills-course',
							emailKey: 'email-1',
							issuedAt: snapshot.occurredAt,
							expiresAt: '2027-01-24T00:00:00.000Z',
							variables: {},
							sendTimeFields: [],
						},
					],
					offers: [
						{
							journeyId: 'crash-course-evergreen-offer',
							couponId: 'coupon-1',
							variables: {},
						},
					],
				},
			})
			await expect(h.run()).resolves.toMatchObject({
				status: 'sent',
				profileVersion: 4,
				links: 0,
				offers: 0,
			})
			expect(h.deliver).toHaveBeenCalledOnce()
			expect(h.deliver).toHaveBeenCalledWith([
				{
					tenantId: 'org-aihero',
					contactId: 'contact-1',
					journeyId: 'contact-directory',
					type: 'contact.profile.updated',
					occurredAt: new Date(now).toISOString(),
					idempotencyKey: `profile:contact-1:4:r${Math.floor(now / (7 * 86400000))}`,
					payload: { profileVersion: 4, ...snapshot.profile },
				},
			])
			expect(h.acknowledge).toHaveBeenCalledWith('contact-1', 4)
		},
	)

	it('reconcile retries unacknowledged content with the original key and since', async () => {
		const h = harness({ reason: 'reconcile', acknowledged: false })
		await expect(h.run()).resolves.toMatchObject({ status: 'sent' })
		expect(h.deliver).toHaveBeenCalledOnce()
		expect(h.deliver).toHaveBeenCalledWith([
			expect.objectContaining({
				idempotencyKey: 'profile:contact-1:4',
				occurredAt: '2026-09-26T16:00:00.000Z',
			}),
		])
	})

	it('a re-statement acceptance arms another full 60-day window with distinct replay-safe keys and no version bump', async () => {
		let clock = now
		const periodMs = 60 * 86400000
		const store = createMemoryContactProfileVersionStore({
			now: () => new Date(clock).toISOString(),
		})
		const original = await store.versionFor(
			'contact-1',
			contactProfileContentHash(snapshot),
		)
		await store.acknowledge('contact-1', original.profileVersion)
		const deliver = vi.fn(async (_events: DrovrShadowEvent[]) => ({
			accepted: 1,
			rejected: 0,
		}))
		const run = () =>
			runContactProfileSync({
				event: { data: { contactId: 'contact-1', reason: 'reconcile' } },
				step: {
					run: async (_id, cb) => cb(),
					sendEvent: async () => undefined,
				},
				env: { AIH_DROVR_PROFILE_SYNC: 'true' },
				readSnapshot: async () => snapshot,
				versionFor: store.versionFor,
				acknowledge: store.acknowledge,
				deliver,
				ownedPath: async () => undefined,
				onSendingJourney: async () => true,
				birth: async () => undefined,
				now: () => clock,
			})
		await expect(run()).resolves.toEqual({
			status: 'skipped',
			reason: 'unchanged',
		})
		clock += periodMs
		await expect(run()).resolves.toMatchObject({
			status: 'sent',
			profileVersion: 1,
		})
		await expect(
			store.versionFor('contact-1', contactProfileContentHash(snapshot)),
		).resolves.toEqual({
			...original,
			acknowledged: true,
			acknowledgedAt: new Date(clock).toISOString(),
		})
		clock += periodMs - 1
		await expect(run()).resolves.toEqual({
			status: 'skipped',
			reason: 'unchanged',
		})
		clock += 1
		await expect(run()).resolves.toMatchObject({
			status: 'sent',
			profileVersion: 1,
		})
		expect(deliver).toHaveBeenCalledTimes(2)
		const keys = deliver.mock.calls.map(([events]) => events[0]!.idempotencyKey)
		expect(new Set(keys).size).toBe(2)
	})

	it('a sweep-due inactive rotation acknowledges unchanged content with a new daily key, distinct from accepted weekly keys and stable on replay', async () => {
		const weekly = harness({
			reason: 'reconcile',
			acknowledged: true,
			acknowledgedAt: new Date(now - 60 * 86400000).toISOString(),
		})
		await expect(weekly.run()).resolves.toMatchObject({ status: 'sent' })
		const sweep = () =>
			harness({
				reason: 'restatement-due',
				acknowledged: true,
				// The weekly re-statement was already accepted this same day.
				acknowledgedAt: new Date(now).toISOString(),
			})
		const first = sweep()
		const replay = sweep()
		for (const h of [first, replay]) {
			await expect(h.run()).resolves.toMatchObject({
				status: 'sent',
				profileVersion: 4,
				links: 0,
				offers: 0,
			})
			expect(h.acknowledge).toHaveBeenCalledWith('contact-1', 4)
			expect(h.deliver.mock.calls[0]![0]).toHaveLength(1)
		}
		const weeklyKey = weekly.deliver.mock.calls[0]![0][0]!.idempotencyKey
		const sweepKey = first.deliver.mock.calls[0]![0][0]!.idempotencyKey
		expect(weeklyKey).toMatch(/:r\d+$/)
		expect(sweepKey).toMatch(/:s\d+$/)
		expect(sweepKey).not.toBe(weeklyKey)
		expect(replay.deliver.mock.calls[0]![0][0]!.idempotencyKey).toBe(sweepKey)
	})

	it('a rejected re-statement does not advance acknowledgement time', async () => {
		const h = harness({
			reason: 'reconcile',
			acknowledged: true,
			delivered: { accepted: 0, rejected: 1 },
		})
		await expect(h.run()).resolves.toEqual({
			status: 'skipped',
			reason: 'drovr-rejected',
		})
		expect(h.acknowledge).not.toHaveBeenCalled()
	})

	it('acknowledges only a full accept', async () => {
		const accepted = harness()
		await accepted.run()
		expect(accepted.acknowledge).toHaveBeenCalledWith('contact-1', 4)
		expect(accepted.order.at(-1)).toBe('acknowledge-version')

		const rejected = harness({ delivered: { accepted: 0, rejected: 1 } })
		await rejected.run()
		expect(rejected.acknowledge).not.toHaveBeenCalled()

		const refused = harness({
			delivered: {
				accepted: 0,
				rejected: 0,
				deferred: [
					{
						event: {
							tenantId: 'org-aihero',
							contactId: 'contact-1',
							journeyId: 'contact-directory',
							type: 'contact.profile.updated',
							occurredAt: '2026-09-26T16:00:00.000Z',
							idempotencyKey: 'profile:contact-1:4',
						},
						reason: 'event-not-live',
					},
				],
			},
		})
		await refused.run()
		expect(refused.acknowledge).not.toHaveBeenCalled()
	})

	it('pushes again after a failed push: an offer is never skipped unless drovr took it', async () => {
		// With the real store: a failed first push leaves the version
		// unacknowledged, so the next offer-issued request still delivers.
		const store = createMemoryContactProfileVersionStore()
		const deliver = vi
			.fn()
			.mockRejectedValueOnce(new Error('drovr 503'))
			.mockResolvedValueOnce({ accepted: 1, rejected: 0 })
			.mockResolvedValueOnce({ accepted: 1, rejected: 0 })
		const run = () =>
			runContactProfileSync({
				event: { data: { contactId: 'contact-1', reason: 'offer-issued' } },
				step: {
					run: async (_id, callback) => callback(),
					sendEvent: async () => undefined,
				},
				env: { AIH_DROVR_PROFILE_SYNC: 'true' },
				readSnapshot: async () => snapshot,
				versionFor: (contactId, hash) => store.versionFor(contactId, hash),
				acknowledge: (contactId, version) =>
					store.acknowledge(contactId, version),
				deliver,
				ownedPath: async () => undefined,
				onSendingJourney: async () => true,
				birth: async () => undefined,
			})
		await expect(run()).rejects.toThrow('drovr 503')
		await expect(run()).resolves.toMatchObject({ status: 'sent' })
		// Now acknowledged: an unchanged offer-issued request skips.
		await expect(run()).resolves.toMatchObject({
			status: 'skipped',
			reason: 'unchanged',
		})
		expect(deliver).toHaveBeenCalledTimes(2)
	})

	it('spends no version on a contact ai-hero does not have', async () => {
		const h = harness({ snapshot: undefined })
		await expect(h.run()).resolves.toEqual({
			status: 'skipped',
			reason: 'contact-missing',
		})
		expect(h.versionFor).not.toHaveBeenCalled()
		expect(h.deliver).not.toHaveBeenCalled()
	})

	it('reads, bumps once, then delivers and answers sent only once drovr took it', async () => {
		const h = harness()
		await expect(h.run()).resolves.toEqual({
			status: 'sent',
			profileVersion: 4,
			links: 0,
			offers: 0,
			accepted: 1,
			rejected: 0,
		})
		expect(h.order).toEqual([
			'sending-journey',
			'read-profile',
			'profile-version',
			'deliver-profile',
			'acknowledge-version',
		])
		expect(h.readSnapshot).toHaveBeenCalledWith({
			contactId: 'contact-1',
			valuePathSlug: 'ai-hero-skills-workflow',
		})
		expect(h.versionFor).toHaveBeenCalledTimes(1)
		expect(h.deliver).toHaveBeenCalledWith([
			expect.objectContaining({
				tenantId: 'org-aihero',
				journeyId: 'contact-directory',
				type: 'contact.profile.updated',
				idempotencyKey: 'profile:contact-1:4',
			}),
		])
	})

	it('versions by content: the hash covers what drovr stores, and every event carries when that version was set', async () => {
		const h = harness()
		await h.run()
		expect(h.versionFor).toHaveBeenCalledWith(
			'contact-1',
			contactProfileContentHash(snapshot),
		)
		expect(h.deliver).toHaveBeenCalledWith([
			expect.objectContaining({
				idempotencyKey: 'profile:contact-1:4',
				occurredAt: '2026-09-26T16:00:00.000Z',
			}),
		])
	})

	it('reports drovr not configured, so the reconcile never counts it as pushed', async () => {
		const h = harness({ delivered: 'not-configured' })
		await expect(h.run()).resolves.toEqual({
			status: 'skipped',
			reason: 'drovr-not-configured',
		})
	})

	it('reports a rejection, so the reconcile never counts a refused profile as pushed', async () => {
		const h = harness({ delivered: { accepted: 2, rejected: 1 } })
		await expect(h.run()).resolves.toEqual({
			status: 'skipped',
			reason: 'drovr-rejected',
		})
	})

	it('issues the path drovr owns for the contact when the request names none', async () => {
		const h = harness({ valuePathSlug: undefined })
		await h.run()
		expect(h.ownedPath).toHaveBeenCalledWith('contact-1')
		expect(h.readSnapshot).toHaveBeenCalledWith({
			contactId: 'contact-1',
			valuePathSlug: 'ai-hero-skills-workflow',
		})
	})
})
