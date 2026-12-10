import { describe, expect, it, vi } from 'vitest'

import {
	beforeDrovrBirths,
	replayContactOwnership,
	type OwnershipReplaySource,
} from './contact-ownership-replay'
import { deliverBatchOrThrow } from './drovr-shadow-delivery'
import {
	deliverDrovrShadowEvent,
	mapDrovrShadowFact,
	type DrovrShadowEvent,
} from './drovr-shadow-emitter'

const purchasedAt = '2026-08-01T01:00:00.000Z'
const signedUpAt = '2026-12-10T01:00:00.000Z'
const config = {
	ingestUrl: 'https://drovr.example.test/events',
	apiKey: 'fixture',
}
const purchase = (purchaseId: string, status: string) => ({
	purchaseId,
	status,
	productId: 'product-fixture',
	totalAmount: '123',
	purchasedAt,
})
const grant = {
	change: 'granted' as const,
	userId: 'user-fixture',
	entitlementId: 'grant-fixture',
	productId: 'workshop-fixture',
	viaProductId: 'product-fixture',
	bundlePolicy: 'fixture',
	occurredAt: purchasedAt,
}
const birth = mapDrovrShadowFact({
	kind: 'contact-created',
	contactId: 'contact-fixture',
	createdAt: signedUpAt,
	sourceLifecycle: 'new',
})[0]!

function fixture(source: OwnershipReplaySource) {
	const wire: DrovrShadowEvent[] = []
	const stored = new Map<string, DrovrShadowEvent>()
	const mirrored = new Set<string>()
	const read = vi.fn(async () => source)
	const fetcher: typeof fetch = vi.fn(async (_url, init) => {
		const body = JSON.parse(String(init?.body))
		const events: DrovrShadowEvent[] = 'events' in body ? body.events : [body]
		for (const event of events) {
			wire.push(event)
			stored.set(event.idempotencyKey, event)
		}
		// Before a directory actor exists, ingress can append a grant and
		// refuse only the fold. The audience reads from the append log.
		if (
			events[0]?.type === 'entitlement.granted' &&
			!stored.has(birth.idempotencyKey)
		) {
			return Response.json(
				{ type: 'urn:drovr:problem:cold-start-unhandled' },
				{ status: 409 },
			)
		}
		return new Response(null, { status: 200 })
	})
	const clampAt = Date.parse(signedUpAt)
	const replay = (id: string) =>
		replayContactOwnership(id, {
			read,
			deliveredKeys: async () => mirrored,
			post: (event) =>
				deliverDrovrShadowEvent({ event, config, fetcher, clampAt }),
			record: async (_, fact) => {
				mirrored.add(fact.semanticIdempotencyKey)
			},
		})
	return {
		wire,
		stored,
		mirrored,
		fetcher,
		clampAt,
		replay,
		read,
		beforeBirths: beforeDrovrBirths(replay),
	}
}

describe('drovr contact ownership replay', () => {
	it('pre-posts the past purchase and live grant for a new signup before the first contact.created', async () => {
		const f = fixture({
			purchases: [purchase('past', 'Restricted')],
			entitlements: [grant],
		})
		expect(f.wire).toEqual([])
		await expect(
			deliverDrovrShadowEvent({ ...f, event: birth, config }),
		).resolves.toEqual({ status: 'accepted' })
		expect(f.wire.map(({ type }) => type)).toEqual([
			'purchase.recorded',
			'entitlement.granted',
			'contact.created',
		])
		expect(f.wire[0]).toMatchObject({
			contactId: birth.contactId,
			occurredAt: purchasedAt,
			journeyId: 'contact-directory',
			idempotencyKey: 'aihero:ai-hero:purchase.recorded:purchase:past',
			payload: {
				productId: 'product-fixture',
				at: purchasedAt,
				sameOffer: false,
			},
		})
		expect(f.mirrored).toEqual(
			new Set([
				'ai-hero:purchase.recorded:purchase:past',
				'ai-hero:entitlement.granted:grant-fixture',
			]),
		)
	})

	it('treats a historical evergreen redemption as ownership, not a new conversion', async () => {
		const f = fixture({
			purchases: [
				{
					...purchase('coupon-order', 'Valid'),
					evergreenOffer: {
						contactId: birth.contactId,
						couponId: `eoj-coupon:${'a'.repeat(64)}`,
					},
				},
			],
			entitlements: [],
		})
		await f.replay(birth.contactId)
		expect(f.wire).toEqual([
			{
				tenantId: 'org-aihero',
				journeyId: 'contact-directory',
				type: 'purchase.recorded',
				contactId: birth.contactId,
				occurredAt: purchasedAt,
				idempotencyKey:
					'aihero:ai-hero:purchase.recorded:purchase:coupon-order',
				payload: {
					productId: 'product-fixture',
					at: purchasedAt,
					sameOffer: false,
				},
			},
		])
	})

	it('uses the same event keys on re-link and does not replay ineligible purchases or revoked grants', async () => {
		const f = fixture({
			purchases: ['Valid', 'Restricted', 'Refunded', 'Pending', 'Canceled'].map(
				(status) => purchase(status, status),
			),
			entitlements: [{ ...grant, change: 'revoked' }],
		})
		await f.replay(birth.contactId)
		await f.replay(birth.contactId)
		expect([...f.mirrored]).toEqual([
			'ai-hero:purchase.recorded:purchase:valid',
			'ai-hero:purchase.recorded:purchase:restricted',
		])
		expect(f.stored.size).toBe(2)
		expect(f.wire).toHaveLength(2)
	})

	it('posts just the birth for a user with no purchases or entitlements', async () => {
		const f = fixture({ purchases: [], entitlements: [] })
		await deliverDrovrShadowEvent({ ...f, event: birth, config })
		expect(f.wire).toEqual([birth])
		expect(f.mirrored.size).toBe(0)
	})

	it('runs the same pre-post before a bulk directory birth', async () => {
		const f = fixture({
			purchases: [purchase('past', 'Valid')],
			entitlements: [],
		})
		const fetcher: typeof fetch = async (url, init) => {
			await f.fetcher(url, init)
			return Response.json({
				accepted: 1,
				rejected: 0,
				failed: 0,
				results: [{ index: 0, status: 'accepted' }],
			})
		}
		await deliverBatchOrThrow({ ...f, events: [birth], config, fetcher })
		expect(f.wire.map(({ type }) => type)).toEqual([
			'purchase.recorded',
			'contact.created',
		])
	})

	it('does not let a directory profile implicitly birth a buyer ahead of replay', async () => {
		const f = fixture({
			purchases: [purchase('past', 'Valid')],
			entitlements: [],
		})
		const profile = {
			...birth,
			type: 'contact.profile.updated' as const,
			idempotencyKey: 'profile-fixture',
		}
		await expect(
			deliverDrovrShadowEvent({ ...f, event: profile, config }),
		).resolves.toEqual({ status: 'accepted' })
		expect(f.wire.map(({ type }) => type)).toEqual([
			'purchase.recorded',
			'contact.profile.updated',
		])
	})

	it('skips the full read for acknowledged directory maintenance, not a real birth', async () => {
		const replay = vi.fn(async () => 0)
		const lookup = vi.fn(async () => new Set([birth.contactId]))
		const guard = beforeDrovrBirths(replay, lookup)
		await guard({
			events: [{ ...birth, type: 'contact.profile.updated' }],
			config,
			clampAt: 0,
		})
		expect(lookup).toHaveBeenCalledWith([birth.contactId])
		expect(replay).not.toHaveBeenCalled()
		await guard({ events: [birth], config, clampAt: 0 })
		expect(replay).toHaveBeenCalledOnce()
	})

	it('defers the failed birth without holding another contact in the batch', async () => {
		const f = fixture({
			purchases: [purchase('past', 'Valid')],
			entitlements: [],
		})
		const otherBirth = {
			...birth,
			contactId: 'other-fixture',
			idempotencyKey: 'other-birth',
		}
		const blocked = beforeDrovrBirths((id) =>
			id !== birth.contactId
				? Promise.resolve(0)
				: replayContactOwnership(id, {
						read: f.read,
						deliveredKeys: async () => new Set(),
						record: async () => {
							throw new Error('must not record')
						},
						post: async () => ({
							status: 'rejected',
							httpStatus: 409,
							problem: { code: 'event-not-live' },
						}),
					}),
		)
		await expect(
			deliverDrovrShadowEvent({
				...f,
				event: birth,
				config,
				beforeBirths: blocked,
			}),
		).resolves.toMatchObject({ status: 'failed' })
		const fetcher: typeof fetch = async (url, init) => {
			await f.fetcher(url, init)
			return Response.json({
				accepted: 1,
				rejected: 0,
				failed: 0,
				results: [{ index: 0, status: 'accepted' }],
			})
		}
		await expect(
			deliverBatchOrThrow({
				...f,
				events: [birth, otherBirth],
				config,
				fetcher,
				beforeBirths: blocked,
			}),
		).resolves.toMatchObject({
			accepted: 1,
			deferred: [{ event: birth, reason: 'ownership-replay' }],
		})
		expect(f.wire).toEqual([otherBirth])
	})
})
