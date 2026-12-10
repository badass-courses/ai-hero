import { describe, expect, it, vi } from 'vitest'

const replayBeforeDrovrBirths = vi.hoisted(() => vi.fn(async () => new Set<string>()))
vi.mock('./contact-ownership-replay-live', () => ({ replayBeforeDrovrBirths }))

import { fanOutOwnedEvents } from './drovr-ownership'
import type { ContactEventRecord, SideEffectIntent } from './types'
import {
	emitDrovrShadowEvents,
	emitDrovrShadowFact,
	mapDrovrShadowFact,
} from './drovr-shadow-emitter'

const occurredAt = '2026-08-30T12:00:00.000Z'

function contactEvent(
	eventType: string,
	overrides: Partial<ContactEventRecord> = {},
): ContactEventRecord {
	return {
		id: 'contact-event-1',
		contactId: 'contact-1',
		providerIdentityId: 'identity-1',
		provider: 'ai-hero',
		providerEventId: 'provider-event-1',
		providerReference: 'provider-reference-1',
		eventType,
		occurredAt,
		semanticIdempotencyKey: `semantic:${eventType}:1`,
		privacyLevel: 'internal',
		identityEvidence: {
			source: 'ai-hero',
			strength: 'strong',
			providerIdentity: {
				provider: 'ai-hero',
				externalId: 'contact-1',
			},
		},
		payloadSummary: {
			summary: 'not forwarded',
			keywords: [],
			restrictedPayloadStored: false,
		},
		schemaVersion: 1,
		createdAt: occurredAt,
		...overrides,
	}
}

function completedIntent(
	overrides: Partial<SideEffectIntent> = {},
): SideEffectIntent {
	return {
		id: 'intent-1',
		nextActionId: 'next-action-1',
		contactId: 'contact-1',
		provider: 'kit',
		type: 'send-value-path-email',
		status: 'completed',
		completedAt: occurredAt,
		idempotencyKey: 'source-intent-key',
		gates: [],
		reviewReasons: [],
		metadata: {
			valuePathSlug: 'ai-hero-skills-workflow',
			emailResourceId: 'ai-hero-skills-workflow.email-2',
		},
		createdAt: '2026-08-30T11:00:00.000Z',
		...overrides,
	}
}

describe('drovr shadow fact mapper', () => {
	it('maps a newly created contact to the directory with the seed contract', () => {
		expect(
			mapDrovrShadowFact({
				kind: 'contact-created',
				contactId: 'contact-1',
				createdAt: occurredAt,
				sourceLifecycle: 'new',
				kitSubscriberId: '4290731338',
			}),
		).toEqual([
			{
				tenantId: 'org-aihero',
				contactId: 'contact-1',
				journeyId: 'contact-directory',
				type: 'contact.created',
				occurredAt,
				idempotencyKey: 'directory:seed:contact-1',
				payload: {
					createdAt: occurredAt,
					kitSubscriberId: '4290731338',
					lifecycle: 'provisional',
					source: 'ai-hero',
					sourceLifecycle: 'new',
				},
			},
		])
	})

	it('maps a skills newsletter subscription to course contact creation', () => {
		expect(
			mapDrovrShadowFact({
				kind: 'contact-event',
				event: contactEvent('skills-newsletter.subscribed'),
			}),
		).toEqual([
			{
				tenantId: 'org-aihero-shadow',
				contactId: 'contact-1',
				journeyId: 'value-path-skills-course',
				type: 'contact.created',
				occurredAt,
				idempotencyKey: 'aihero:semantic:skills-newsletter.subscribed:1',
			},
		])
	})

	it('maps an answer selection to the email position carried by click progression', () => {
		const event = contactEvent('value-path.answer-selected', {
			payloadSummary: {
				summary: 'not forwarded',
				keywords: [
					'value-path',
					'answer-selected',
					'ai-hero-skills-workflow.email-3',
				],
				restrictedPayloadStored: false,
			},
		})

		expect(mapDrovrShadowFact({ kind: 'contact-event', event })).toEqual([
			{
				tenantId: 'org-aihero-shadow',
				contactId: 'contact-1',
				journeyId: 'value-path-skills-course',
				type: 'value-path.answer-selected',
				occurredAt,
				idempotencyKey: 'aihero:semantic:value-path.answer-selected:1',
				payload: {
					emailResourceId: 'ai-hero-skills-workflow.email-3',
				},
			},
		])
	})

	it('carries the team email a lesson 1 "Team workflows" answer switches to', () => {
		const event = contactEvent('value-path.answer-selected', {
			payloadSummary: {
				summary: 'not forwarded',
				keywords: [
					'value-path',
					'answer-selected',
					'ai-hero-skills-workflow.email-0',
					'ai-hero-skills-workflow',
					'team',
				],
				nextEmailResourceId: 'ai-hero-skills-team-workflow.team-email-1',
				restrictedPayloadStored: false,
			},
		})

		expect(mapDrovrShadowFact({ kind: 'contact-event', event })).toEqual([
			expect.objectContaining({
				type: 'value-path.answer-selected',
				payload: {
					emailResourceId: 'ai-hero-skills-workflow.email-0',
					nextEmailResourceId: 'ai-hero-skills-team-workflow.team-email-1',
				},
			}),
		])
	})

	it.each([
		['an individual next email', 'ai-hero-skills-workflow.email-1'],
		['a team email at the wrong position', 'ai-hero-skills-team-workflow.team-email-3'],
		['an unknown id', 'something-else'],
	])('drops %s so the answer folds as before', (_name, next) => {
		const event = contactEvent('value-path.answer-selected', {
			payloadSummary: {
				summary: 'not forwarded',
				keywords: ['value-path', 'answer-selected', 'ai-hero-skills-workflow.email-0'],
				nextEmailResourceId: next,
				restrictedPayloadStored: false,
			},
		})

		expect(
			mapDrovrShadowFact({ kind: 'contact-event', event })[0]?.payload,
		).toEqual({ emailResourceId: 'ai-hero-skills-workflow.email-0' })
	})

	it('keeps a team email answer on its own team id', () => {
		const event = contactEvent('value-path.answer-selected', {
			payloadSummary: {
				summary: 'not forwarded',
				keywords: [
					'value-path',
					'answer-selected',
					'ai-hero-skills-team-workflow.team-email-3',
					'ai-hero-skills-team-workflow',
				],
				restrictedPayloadStored: false,
			},
		})

		expect(
			mapDrovrShadowFact({ kind: 'contact-event', event })[0]?.payload,
		).toEqual({ emailResourceId: 'ai-hero-skills-team-workflow.team-email-3' })
	})

	it('maps a completed email intent with a deterministic intent key', () => {
		const fact = {
			kind: 'side-effect-intent-completed' as const,
			intent: completedIntent(),
		}

		expect(mapDrovrShadowFact(fact)).toEqual([
			{
				tenantId: 'org-aihero-shadow',
				contactId: 'contact-1',
				journeyId: 'value-path-skills-course',
				type: 'email.completed',
				occurredAt,
				idempotencyKey: 'aihero:intent-completed:intent-1',
				payload: {
					emailResourceId: 'ai-hero-skills-workflow.email-2',
					provider: 'kit',
				},
			},
		])
		expect(mapDrovrShadowFact(fact)).toEqual(mapDrovrShadowFact(fact))
	})

	it('routes a drovr-owned completed intent to its owner tenant and mirrors it to the shadow', () => {
		const events = mapDrovrShadowFact({
			kind: 'side-effect-intent-completed',
			intent: completedIntent({
				metadata: {
					source: 'drovr',
					drovr: {
						tenantId: 'org-aihero',
						journeyId: 'value-path-skills-course',
						intentKey:
							'intent:org-aihero:contact-1:value-path-skills-course:email2.pending:drip.email1To2:0',
						dueAt: occurredAt,
					},
					valuePathSlug: 'ai-hero-skills-workflow',
					emailResourceId: 'ai-hero-skills-workflow.email-2',
				},
			}),
		})
		expect(events).toEqual([
			{
				tenantId: 'org-aihero',
				contactId: 'contact-1',
				journeyId: 'value-path-skills-course',
				type: 'email.completed',
				occurredAt,
				idempotencyKey:
					'completion:intent:org-aihero:contact-1:value-path-skills-course:email2.pending:drip.email1To2:0',
				payload: { emailResourceId: 'ai-hero-skills-workflow.email-2' , provider: 'kit' },
			},
			{
				tenantId: 'org-aihero-shadow',
				contactId: 'contact-1',
				journeyId: 'value-path-skills-course',
				type: 'email.completed',
				occurredAt,
				idempotencyKey: 'aihero:intent-completed:intent-1',
				payload: { emailResourceId: 'ai-hero-skills-workflow.email-2' , provider: 'kit' },
			},
		])
	})

	it.each([
		'value-path-skills-course',
		'crash-course-evergreen-offer',
	] as const)(
		'maps a %s journey.owner.assigned event to only that authority birth',
		(journeyId) => {
			const providerEventId = `drovr-owner:contact-1:${journeyId}`
			const semanticIdempotencyKey = `kit:journey.owner.assigned:kit-1:${providerEventId}`
			const events = mapDrovrShadowFact({
				kind: 'contact-event',
				event: contactEvent('journey.owner.assigned', {
					providerEventId,
					semanticIdempotencyKey,
				}),
			})
			expect(events).toEqual([
				{
					tenantId: 'org-aihero',
					contactId: 'contact-1',
					journeyId,
					type: 'contact.created',
					occurredAt,
					idempotencyKey: `aihero:${semanticIdempotencyKey}`,
				},
			])
		},
	)

	it('records a shadow-newsletter assignment as a gate, not an early birth', () => {
		const events = mapDrovrShadowFact({
			kind: 'contact-event',
			event: contactEvent('journey.owner.assigned', {
				providerEventId: 'drovr-owner:contact-1:shadow-newsletter',
				semanticIdempotencyKey:
					'kit:journey.owner.assigned:kit-1:drovr-owner:contact-1:shadow-newsletter',
			}),
		})
		expect(events).toEqual([])
	})

	it('maps a new durable course completion to both journeys with fallback timezone', () => {
		const events = mapDrovrShadowFact({
			kind: 'course-completed',
			contactId: 'contact-1',
			valuePathSlug: 'ai-hero-skills-workflow',
			completedAt: occurredAt,
		})

		expect(events).toEqual([
			{
				tenantId: 'org-aihero-shadow',
				contactId: 'contact-1',
				journeyId: 'value-path-skills-course',
				type: 'course.sequence-exhausted',
				occurredAt,
				idempotencyKey: 'aihero:completion:contact-1:ai-hero-skills-workflow',
			},
			{
				tenantId: 'org-aihero-shadow',
				contactId: 'contact-1',
				journeyId: 'crash-course-evergreen-offer',
				type: 'course.sequence-exhausted',
				occurredAt,
				idempotencyKey: 'aihero:completion:contact-1:ai-hero-skills-workflow',
				payload: {
					valuePathSlug: 'ai-hero-skills-workflow',
					completedAt: occurredAt,
					timezone: 'America/Los_Angeles',
					timezoneSource: 'fallback',
				},
			},
			{
				tenantId: 'org-aihero-shadow',
				contactId: 'contact-1',
				journeyId: 'shadow-newsletter',
				type: 'contact.created',
				occurredAt,
				idempotencyKey:
					'contact:org-aihero-shadow:contact-1:shadow-newsletter:birth',
				payload: {
					timezone: 'America/Los_Angeles',
					timezoneSource: 'fallback',
				},
			},
		])
	})

	it('uses only a valid Vercel timezone header for course completion', () => {
		const baseFact = {
			kind: 'course-completed' as const,
			contactId: 'contact-1',
			valuePathSlug: 'ai-hero-skills-workflow',
			completedAt: occurredAt,
		}
		const evergreen = (timezoneHeader?: string) =>
			mapDrovrShadowFact({ ...baseFact, timezoneHeader }).find(
				(event) => event.journeyId === 'crash-course-evergreen-offer',
			)

		expect(evergreen('Asia/Tokyo')?.payload).toMatchObject({
			timezone: 'Asia/Tokyo',
			timezoneSource: 'vercel-header',
		})
		expect(evergreen('not-a-zone')?.payload).toMatchObject({
			timezone: 'America/Los_Angeles',
			timezoneSource: 'fallback',
		})
	})

	it('maps a live course exhaustion to all three handoff events with its pinned zone', () => {
		const events = mapDrovrShadowFact({
			kind: 'course-exhausted',
			contactId: 'contact-1',
			valuePathSlug: 'ai-hero-skills-workflow',
			completedAt: '2026-08-30T12:00:00.000Z',
			exhaustedAt: '2026-08-31T16:00:00.000Z',
			timezone: {
				timezone: 'Asia/Tokyo',
				timezoneSource: 'vercel-header',
			},
		})

		expect(events).toEqual([
			expect.objectContaining({
				journeyId: 'value-path-skills-course',
				type: 'course.sequence-exhausted',
				occurredAt: '2026-08-31T16:00:00.000Z',
			}),
			expect.objectContaining({
				journeyId: 'crash-course-evergreen-offer',
				type: 'course.sequence-exhausted',
				occurredAt: '2026-08-31T16:00:00.000Z',
				payload: {
					valuePathSlug: 'ai-hero-skills-workflow',
					completedAt: '2026-08-30T12:00:00.000Z',
					timezone: 'Asia/Tokyo',
					timezoneSource: 'vercel-header',
				},
			}),
			expect.objectContaining({
				journeyId: 'shadow-newsletter',
				type: 'contact.created',
				occurredAt: '2026-08-31T16:00:00.000Z',
				payload: {
					timezone: 'Asia/Tokyo',
					timezoneSource: 'vercel-header',
				},
			}),
		])
	})

	it('carries validated purchase timezone evidence into the newsletter birth', () => {
		const event = contactEvent('purchase.recorded', {
			payloadSummary: {
				summary: 'purchase',
				keywords: ['purchase-recorded', 'product-ai-hero'],
				restrictedPayloadStored: false,
			},
			domainPayload: {
				deadlineTimeZone: {
					type: 'BrowserEntryHeader',
					timeZone: 'America/New_York',
				},
			},
		})
		const events = mapDrovrShadowFact({ kind: 'contact-event', event })

		expect(
			events.find((item) => item.journeyId === 'shadow-newsletter')?.payload,
		).toEqual({
			timezone: 'America/New_York',
			timezoneSource: 'vercel-header',
		})
	})

	// Row 194: drovr counted every Crash Course purchase in the offer as the
	// offer converting. The coupon names the conversion; only the evergreen
	// journey hears it, because value-path's purchaseIsSameOffer guard reads
	// sameOffer as its own offer's.
	it('tells only the evergreen journey which coupon converted', () => {
		const couponId = `eoj-coupon:${'a'.repeat(64)}`
		const events = mapDrovrShadowFact({
			kind: 'contact-event',
			event: contactEvent('purchase.recorded', {
				payloadSummary: {
					summary: 'purchase',
					keywords: ['purchase-recorded', 'product-ma254', 'status-valid'],
					restrictedPayloadStored: false,
				},
				domainPayload: { evergreenOffer: { couponId, sameOffer: true } },
			}),
		})

		const byJourney = Object.fromEntries(
			events.map((item) => [item.journeyId, item.payload]),
		)
		expect(byJourney['crash-course-evergreen-offer']).toEqual({
			productId: 'product-ma254',
			couponId,
			sameOffer: true,
		})
		expect(byJourney['value-path-skills-course']).toEqual({
			productId: 'product-ma254',
		})
		expect(byJourney['contact-directory']).toEqual({
			productId: 'product-ma254',
		})
	})

	// The shadow-tenant original is discarded at delivery; what reaches drovr
	// is the owner copy fanOutOwnedEvents makes for a drovr-owned contact
	// (every evergreen coupon contact is). The copy must keep the coupon.
	it('keeps couponId and sameOffer on the owner copy an owned contact gets', () => {
		const couponId = `eoj-coupon:${'a'.repeat(64)}`
		const mapped = mapDrovrShadowFact({
			kind: 'contact-event',
			event: contactEvent('purchase.recorded', {
				payloadSummary: {
					summary: 'purchase',
					keywords: ['purchase-recorded', 'product-ma254', 'status-valid'],
					restrictedPayloadStored: false,
				},
				domainPayload: { evergreenOffer: { couponId, sameOffer: true } },
			}),
		})
		const authorityEvergreen = (owned: string[]) =>
			fanOutOwnedEvents(mapped, new Set(owned), new Set()).filter(
				(item) =>
					item.tenantId === 'org-aihero' &&
					item.journeyId === 'crash-course-evergreen-offer',
			)

		expect(authorityEvergreen(['contact-1'])).toEqual([
			expect.objectContaining({
				type: 'purchase.recorded',
				payload: { productId: 'product-ma254', couponId, sameOffer: true },
			}),
		])
		// An unowned contact's evergreen fact never reaches the authority tenant.
		expect(authorityEvergreen([])).toEqual([])
	})

	it.each([
		['a non-evergreen coupon', { couponId: 'coupon-1', sameOffer: true }],
		['no sameOffer', { couponId: `eoj-coupon:${'a'.repeat(64)}` }],
		[
			'sameOffer not true',
			{ couponId: `eoj-coupon:${'a'.repeat(64)}`, sameOffer: 'true' },
		],
	])('drops an evergreen offer payload with %s', (_label, evergreenOffer) => {
		const events = mapDrovrShadowFact({
			kind: 'contact-event',
			event: contactEvent('purchase.recorded', {
				payloadSummary: {
					summary: 'purchase',
					keywords: ['purchase-recorded', 'product-ma254', 'status-valid'],
					restrictedPayloadStored: false,
				},
				domainPayload: { evergreenOffer },
			}),
		})
		expect(
			events.find((item) => item.journeyId === 'crash-course-evergreen-offer')
				?.payload,
		).toEqual({ productId: 'product-ma254' })
	})

	it.each(['contact.unsubscribed', 'purchase.recorded'])(
		'forwards %s to both journeys',
		(eventType) => {
			const event = contactEvent(eventType, {
				payloadSummary: {
					summary: 'not forwarded',
					keywords:
						eventType === 'purchase.recorded'
							? ['purchase-recorded', 'product-ai-hero', 'status-valid']
							: ['contact-unsubscribed'],
					restrictedPayloadStored: false,
				},
			})
			const events = mapDrovrShadowFact({ kind: 'contact-event', event })

			expect(events.map(({ journeyId }) => journeyId)).toEqual(
				eventType === 'purchase.recorded'
					? [
							'value-path-skills-course',
							'crash-course-evergreen-offer',
							'contact-directory',
							'shadow-newsletter',
						]
					: [
							'value-path-skills-course',
							'crash-course-evergreen-offer',
							'contact-directory',
						],
			)
			if (eventType === 'purchase.recorded') {
				expect(events[0]?.payload).toEqual({ productId: 'product-ai-hero' })
				expect(events[1]?.payload).toEqual({ productId: 'product-ai-hero' })
				expect(events[2]?.tenantId).toBe('org-aihero')
				expect(events[2]?.payload).toEqual({ productId: 'product-ai-hero' })
				expect(events[3]?.payload).toEqual({
					timezone: 'America/Los_Angeles',
					timezoneSource: 'fallback',
				})
			} else {
				expect(events.every((item) => item.payload === undefined)).toBe(true)
			}
		},
	)

	it.each(['contact.unsubscribed', 'contact.bounced', 'contact.complained'])(
		'sends every %s to org-aihero\'s directory, owned or not, so drovr writes its suppression row',
		(eventType) => {
			// mig-10 (2026-09-27): an ai-hero-origin stop only reached the
			// shadow tenant, so an unowned contact's unsubscribe wrote no
			// org-aihero suppression row. The directory stop, under the
			// contact event's own key (drovr keys by tenant, contact, journey
			// and key, so it never collides with the shadow copies).
			const events = mapDrovrShadowFact({
				kind: 'contact-event',
				event: contactEvent(eventType),
			})
			expect(events).toContainEqual({
				tenantId: 'org-aihero',
				contactId: 'contact-1',
				journeyId: 'contact-directory',
				type: eventType,
				occurredAt,
				// The contact event's own key, the same one its shadow copies carry.
				idempotencyKey: `aihero:semantic:${eventType}:1`,
			})
			expect(new Set(events.map((event) => event.idempotencyKey)).size).toBe(1)
			if (eventType !== 'contact.unsubscribed')
				expect(events).toHaveLength(1)
		},
	)

	it('does not put an unsubscribe email into the drovr idempotency key', () => {
		const [event] = mapDrovrShadowFact({
			kind: 'contact-event',
			event: contactEvent('contact.unsubscribed', {
				semanticIdempotencyKey:
					'kit:contact.unsubscribed:learner@example.com:newsletter',
			}),
		})

		expect(event?.idempotencyKey).toBe('aihero:contact-event:contact-event-1')
		expect(JSON.stringify(event)).not.toContain('learner@example.com')
	})

	it('ignores every other source fact', () => {
		expect(
			mapDrovrShadowFact({
				kind: 'contact-event',
				event: contactEvent('content.read'),
			}),
		).toEqual([])
	})
})

describe('retired drovr direct sender', () => {
	const authorityCompletion = () => ({
		kind: 'side-effect-intent-completed' as const,
		intent: completedIntent({
			metadata: {
				source: 'drovr',
				drovr: {
					tenantId: 'org-aihero',
					journeyId: 'value-path-skills-course',
					intentKey: 'k',
					dueAt: occurredAt,
				},
				valuePathSlug: 'ai-hero-skills-workflow',
				emailResourceId: 'ai-hero-skills-workflow.email-2',
			},
		}),
	})

	it('discards a shadow-only fact after mapping and logs one tenant group', async () => {
		const fetch = vi.fn()
		const info = vi.fn()

		await emitDrovrShadowFact(
			{
				kind: 'contact-event',
				event: contactEvent('skills-newsletter.subscribed'),
			},
			{
				config: {
					ingestUrl: 'https://drovr.test/events',
					authorityApiKey: 'authority-key',
				},
				fetch,
				info,
			},
		)

		expect(fetch).not.toHaveBeenCalled()
		expect(info).toHaveBeenCalledOnce()
		expect(info).toHaveBeenCalledWith('drovr.shadow.events_discarded', {
			tenantId: 'org-aihero-shadow',
			count: 1,
			deliveryLane: 'direct',
		})
	})

	it('posts the unchanged authority event and discards only its shadow mirror', async () => {
		const fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
		const info = vi.fn()
		const fact = authorityCompletion()
		const authorityEvent = mapDrovrShadowFact(fact).find(
			(event) => event.tenantId === 'org-aihero',
		)

		await emitDrovrShadowFact(fact, {
			config: {
				ingestUrl: 'https://drovr.test/events',
				authorityApiKey: 'authority-key',
			},
			fetch,
			info,
		})

		expect(fetch).toHaveBeenCalledOnce()
		expect(fetch).toHaveBeenCalledWith(
			'https://drovr.test/events',
			expect.objectContaining({
				method: 'POST',
				headers: {
					authorization: 'Bearer authority-key',
					'content-type': 'application/json',
				},
				body: JSON.stringify(authorityEvent),
			}),
		)
		expect(info).toHaveBeenCalledWith('drovr.shadow.events_discarded', {
			tenantId: 'org-aihero-shadow',
			count: 1,
			deliveryLane: 'direct',
		})
	})

	it('returns only blocked births even with a custom fetch', async () => {
		const healthy = {
			tenantId: 'org-aihero', journeyId: 'contact-directory',
			type: 'contact.created', contactId: 'healthy', idempotencyKey: 'healthy-birth',
			occurredAt: new Date().toISOString(),
		} as const
		const blocked = { ...healthy, contactId: 'blocked', idempotencyKey: 'blocked-birth' }
		replayBeforeDrovrBirths.mockResolvedValueOnce(new Set(['blocked']))
		const fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
		await expect(emitDrovrShadowEvents([blocked, healthy], {
			config: { ingestUrl: 'https://drovr.test/events', authorityApiKey: 'fixture' },
			fetch, readBirthOptOuts: async () => [], rethrow: true,
		})).resolves.toEqual({ deferred: [blocked] })
		expect(fetch).toHaveBeenCalledOnce()
		expect(JSON.parse(fetch.mock.calls[0]![1].body)).toMatchObject({contactId: 'healthy'})
	})

	it('never posts an authority event about a synthetic principal', async () => {
		const fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
		const fact = authorityCompletion()
		const events = mapDrovrShadowFact({
			...fact,
			intent: { ...fact.intent, contactId: 'synthetic_run-1' },
		})
		expect(events.some((event) => event.tenantId === 'org-aihero')).toBe(true)

		await emitDrovrShadowEvents(events, {
			config: {
				ingestUrl: 'https://drovr.test/events',
				authorityApiKey: 'authority-key',
			},
			fetch,
			info: vi.fn(),
		})

		expect(fetch).not.toHaveBeenCalled()
	})

	it('keeps authority rejection and network handling unchanged', async () => {
		const rejectedFetch = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ title: 'Unknown event' }), {
				status: 422,
				headers: { 'content-type': 'application/problem+json' },
			}),
		)
		const warn = vi.fn()
		const options = {
			config: {
				ingestUrl: 'https://drovr.test/events',
				authorityApiKey: 'authority-key',
			},
			fetch: rejectedFetch,
			info: vi.fn(),
			warn,
		}

		await emitDrovrShadowFact(authorityCompletion(), options)
		expect(rejectedFetch).toHaveBeenCalledOnce()
		expect(warn).toHaveBeenCalledWith(
			'drovr.shadow.rejected',
			expect.objectContaining({
				status: 422,
				problem: expect.objectContaining({ title: 'Unknown event' }),
			}),
		)

		const failedFetch = vi.fn().mockRejectedValue(new Error('network down'))
		await emitDrovrShadowFact(authorityCompletion(), {
			...options,
			fetch: failedFetch,
		})
		expect(failedFetch).toHaveBeenCalledOnce()
		expect(warn).toHaveBeenCalledWith('drovr.shadow.emit_failed', {
			eventCount: 1,
			error: 'network down',
		})
	})

	it('rethrows a failed post after the warning when the caller asks, so a fallback can report it', async () => {
		const warn = vi.fn()
		const failedFetch = vi.fn().mockRejectedValue(new Error('network down'))
		await expect(
			emitDrovrShadowEvents(mapDrovrShadowFact(authorityCompletion()), {
				config: {
					ingestUrl: 'https://drovr.test/events',
					authorityApiKey: 'authority-key',
				},
				fetch: failedFetch,
				info: vi.fn(),
				warn,
				rethrow: true,
			}),
		).rejects.toThrow('network down')
		expect(warn).toHaveBeenCalledWith('drovr.shadow.emit_failed', {
			eventCount: 1,
			error: 'network down',
		})
	})

	it('warns and skips an authority event when its key is absent', async () => {
		const fetch = vi.fn()
		const warn = vi.fn()
		await emitDrovrShadowFact(authorityCompletion(), {
			config: { ingestUrl: 'https://drovr.test/events' },
			fetch,
			info: vi.fn(),
			warn,
		})

		expect(fetch).not.toHaveBeenCalled()
		expect(warn).toHaveBeenCalledWith(
			'drovr.shadow.tenant_key_missing',
			expect.objectContaining({ tenantId: 'org-aihero' }),
		)
	})
})

describe('evergreen send completions', () => {
	it('completes to the owning evergreen actor only, carrying the message id', () => {
		const events = mapDrovrShadowFact({
			kind: 'side-effect-intent-completed',
			intent: {
				id: 'row-1',
				nextActionId: 'drovr:abc',
				contactId: 'contact-1',
				provider: 'kit',
				type: 'send-evergreen-email',
				status: 'completed',
				completedAt: '2026-09-17T16:00:00.000Z',
				idempotencyKey: 'contact:contact-1:evergreen:bridge_can_engineer_v1',
				gates: [],
				reviewReasons: [],
				metadata: {
					source: 'drovr',
					messageId: 'bridge_can_engineer_v1',
					slot: 'B1',
					kitSequenceId: '2887679',
					drovr: {
						tenantId: 'org-aihero',
						journeyId: 'crash-course-evergreen-offer',
						intentKey: 'k1',
					},
				},
				createdAt: '2026-09-17T15:59:00.000Z',
			},
		})
		expect(events).toEqual([
			{
				tenantId: 'org-aihero',
				contactId: 'contact-1',
				journeyId: 'crash-course-evergreen-offer',
				type: 'email.completed',
				occurredAt: '2026-09-17T16:00:00.000Z',
				idempotencyKey: 'completion:k1',
				payload: { messageId: 'bridge_can_engineer_v1' , provider: 'kit' },
			},
		])
	})
})

describe('shadow-newsletter completions', () => {
	it('completes to the shadow-newsletter actor with the catalog message id', () => {
		const events = mapDrovrShadowFact({
			kind: 'side-effect-intent-completed',
			intent: {
				id: 'row-shadow',
				nextActionId: 'drovr:abc',
				contactId: 'contact-1',
				provider: 'kit',
				type: 'send-shadow-newsletter-email',
				status: 'completed',
				completedAt: '2026-09-26T18:00:00.000Z',
				idempotencyKey:
					'contact:contact-1:shadow-newsletter:agents_md_big_problem_v1',
				gates: [],
				reviewReasons: [],
				metadata: {
					source: 'drovr',
					newsletter: 'shadow-newsletter',
					catalogRevision: 'kit-2625552-2026-09-19',
					messageId: 'agents_md_big_problem_v1',
					position: 0,
					kitSequenceId: '2899143',
					drovr: {
						tenantId: 'org-aihero-shadow',
						journeyId: 'shadow-newsletter',
						intentKey: 'k-shadow',
					},
				},
				createdAt: '2026-09-26T17:59:00.000Z',
			},
		})
		expect(events).toEqual([
			{
				tenantId: 'org-aihero-shadow',
				contactId: 'contact-1',
				journeyId: 'shadow-newsletter',
				type: 'email.completed',
				occurredAt: '2026-09-26T18:00:00.000Z',
				idempotencyKey: 'completion:k-shadow',
				payload: { messageId: 'agents_md_big_problem_v1' , provider: 'kit' },
			},
		])
	})
})

describe('terminal drovr intent failures', () => {
	it.each([
		['issue-evergreen-coupon', 'coupon.failed'],
		['send-evergreen-email', 'intent.failed'],
		['subscribe-evergreen-list', 'intent.failed'],
	] as const)('posts %s as %s to the owning actor with the completion key', (type, eventType) => {
		const events = mapDrovrShadowFact({
			kind: 'side-effect-intent-failed',
			intent: {
				id: 'row-1', nextActionId: 'drovr:abc', contactId: 'contact-1', provider: 'kit', type,
				status: 'failed', completedAt: null,
				idempotencyKey: 'local-row-key', gates: [],
				reviewReasons: ['coupon-intent-invalid'],
				metadata: { source: 'drovr', failedAt: '2026-09-10T16:00:05.000Z',
					lastError: 'contact@example.com private failure',
					drovr: { tenantId: 'org-aihero', journeyId: 'crash-course-evergreen-offer', intentKey: 'k-coupon' } },
				createdAt: '2026-09-10T16:00:01.000Z',
			},
		})
		expect(events).toEqual([{
			tenantId: 'org-aihero', contactId: 'contact-1', journeyId: 'crash-course-evergreen-offer',
			type: eventType, occurredAt: '2026-09-10T16:00:05.000Z',
			idempotencyKey: 'completion:k-coupon',
			payload: { reasonClass: 'coupon-intent-invalid', reason: 'coupon-intent-invalid' },
		}])
	})

	it('never closes a list.unsubscribe intent: its failed rows are retries', () => {
		const events = mapDrovrShadowFact({
			kind: 'side-effect-intent-failed',
			intent: {
				id: 'row-1', nextActionId: 'drovr:abc', contactId: 'contact-1', provider: 'kit',
				type: 'unsubscribe-kit-list', status: 'failed', completedAt: null,
				idempotencyKey: 'contact:contact-1:list-unsubscribe:all', gates: [], reviewReasons: [],
				metadata: { source: 'drovr', failedAt: '2026-09-10T16:00:05.000Z', retryReason: 'kit-503',
					drovr: { tenantId: 'org-aihero', journeyId: 'crash-course-evergreen-offer', intentKey: 'k-unsub' } },
				createdAt: '2026-09-10T16:00:01.000Z',
			},
		})
		expect(events).toEqual([])
	})
})

describe('evergreen coupon completions', () => {
	it('completes to the owning evergreen actor as coupon.issued with the coupon id and expiry', () => {
		const events = mapDrovrShadowFact({
			kind: 'side-effect-intent-completed',
			intent: {
				id: 'row-1',
				nextActionId: 'drovr:abc',
				contactId: 'contact-1',
				provider: 'kit',
				type: 'issue-evergreen-coupon',
				status: 'completed',
				completedAt: '2026-09-10T16:00:05.000Z',
				idempotencyKey: 'contact:contact-1:evergreen:coupon',
				gates: [],
				reviewReasons: [],
				metadata: {
					source: 'drovr',
					couponId: 'eoj-coupon:abc',
					expiresAt: '2026-09-15T06:59:59.000Z',
					drovr: {
						tenantId: 'org-aihero',
						journeyId: 'crash-course-evergreen-offer',
						intentKey: 'k-coupon',
					},
				},
				createdAt: '2026-09-10T16:00:01.000Z',
			},
		})
		expect(events).toEqual([
			{
				tenantId: 'org-aihero',
				contactId: 'contact-1',
				journeyId: 'crash-course-evergreen-offer',
				type: 'coupon.issued',
				occurredAt: '2026-09-10T16:00:05.000Z',
				idempotencyKey: 'completion:k-coupon',
				payload: {
					couponId: 'eoj-coupon:abc',
					expiresAt: '2026-09-15T06:59:59.000Z',
				},
			},
		])
	})
})

describe('evergreen list handoff completions', () => {
	it('completes the shadow-newsletter handoff to the owning actor as shadow.entered', () => {
		const events = mapDrovrShadowFact({
			kind: 'side-effect-intent-completed',
			intent: {
				id: 'row-1',
				nextActionId: 'drovr:abc',
				contactId: 'contact-1',
				provider: 'kit',
				type: 'subscribe-evergreen-list',
				status: 'completed',
				completedAt: '2026-09-22T16:00:05.000Z',
				idempotencyKey: 'contact:contact-1:evergreen:list:shadow-newsletter',
				gates: [],
				reviewReasons: [],
				metadata: {
					source: 'drovr',
					list: 'shadow-newsletter',
					kitSequenceId: '2625552',
					timezone: 'America/New_York',
					timezoneSource: 'vercel-header',
					drovr: {
						tenantId: 'org-aihero',
						journeyId: 'crash-course-evergreen-offer',
						intentKey: 'k-list',
					},
				},
				createdAt: '2026-09-22T16:00:01.000Z',
			},
		})
		expect(events).toEqual([
			{
				tenantId: 'org-aihero',
				contactId: 'contact-1',
				journeyId: 'crash-course-evergreen-offer',
				type: 'shadow.entered',
				occurredAt: '2026-09-22T16:00:05.000Z',
				idempotencyKey: 'completion:k-list',
				payload: { list: 'shadow-newsletter' },
			},
			{
				tenantId: 'org-aihero-shadow',
				contactId: 'contact-1',
				journeyId: 'shadow-newsletter',
				type: 'contact.created',
				occurredAt: '2026-09-22T16:00:05.000Z',
				idempotencyKey:
					'contact:org-aihero-shadow:contact-1:shadow-newsletter:birth',
				payload: {
					timezone: 'America/New_York',
					timezoneSource: 'vercel-header',
				},
			},
		])
	})
})
