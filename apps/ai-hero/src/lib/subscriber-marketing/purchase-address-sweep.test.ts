import { describe, expect, it, vi } from 'vitest'

import { drovrEntitlementEventsFor } from '../included-product-entitlement-events'
import {
	deliverResolvedPurchaseEvents,
	DrovrBackpressureError,
	drovrPurchaseRecordedEventsFor,
	resolveDrovrContacts,
	type DrovrContactResolution,
} from './drovr-purchase-resolve'
import {
	decodeSweepCursor,
	encodeSweepCursor,
	SWEEP_HOLD_MS,
	SWEEP_POST_INTERVAL_MS,
	sweepModeOf,
	sweepPurchaseAddressPage,
	type SweepFact,
	type SweepPorts,
	type SweepPurchase,
} from './purchase-address-sweep'
import {
	createPurchaseAddressSweepMarks,
	PURCHASE_ADDRESS_SWEEP_MARKS_KEY,
} from './purchase-address-sweep-marks'

const fact = (
	reference: string,
	overrides: Partial<SweepFact> = {},
): SweepFact => ({
	kind: 'purchase',
	reference,
	ownerUserId: 'user-1',
	email: 'owner@example.test',
	holders: new Set(),
	eventsFor: async (contactId) => [{ reference, contactId }] as never,
	...overrides,
})
const purchase = (n: number, facts = [fact(`p-${n}`)]): SweepPurchase => ({
	cursor: { createdAt: `2026-11-02T00:00:0${n}.000Z`, purchaseId: `p-${n}` },
	facts,
})

function rig(
	page: SweepPurchase[],
	answer: DrovrContactResolution = {
		status: 'resolved',
		contactId: 'contact-minted',
	},
	owners: Map<string, string | null> = new Map(),
) {
	const marks = new Map<string, string>()
	const deliver = vi.fn(async (events: readonly unknown[]) => ({
		accepted: events.length,
		rejected: 0,
	}))
	const resolve = vi.fn(
		async (emails: readonly string[]) =>
			new Map(emails.map((email) => [email, answer])),
	)
	const sleep = vi.fn(async (_ms: number) => undefined)
	const ports: SweepPorts = {
		readPage: async () => page,
		resolve,
		sleep,
		contactOwners: async () => owners,
		deliver,
		readDelivered: async () => new Map(marks),
		markDelivered: async (reference, contactId) => {
			marks.set(reference, contactId)
		},
	}
	const run = (
		overrides: Partial<Parameters<typeof sweepPurchaseAddressPage>[0]> = {},
	) =>
		sweepPurchaseAddressPage({
			ports,
			after: null,
			since: '2026-10-01T00:00:00.000Z',
			until: '2026-12-01T00:00:00.000Z',
			dryRun: false,
			...overrides,
		})
	return { ports, deliver, resolve, sleep, run }
}

describe('purchase address sweep', () => {
	it('tells a contact drovr made after the purchase about it and its included grant, once', async () => {
		const { deliver, run } = rig([
			purchase(1, [
				fact('p-1'),
				fact('g-1', { kind: 'grant', holders: new Set() }),
			]),
		])

		const first = await run()
		expect(first.counts).toMatchObject({
			purchases: 1,
			duePurchases: 1,
			dueGrants: 1,
			accepted: 2,
			purchasesUnrecorded: 1,
			grantsUnrecorded: 1,
		})
		expect(deliver.mock.calls.map(([events]) => events[0])).toEqual([
			{ reference: 'p-1', contactId: 'contact-minted' },
			{ reference: 'g-1', contactId: 'contact-minted' },
		])

		const second = await run()
		expect(second.counts).toMatchObject({ accepted: 0, covered: 2 })
		expect(deliver).toHaveBeenCalledTimes(2)
	})

	it('reaches the older contact at an address the account moved to', async () => {
		const { deliver, run } = rig(
			[purchase(1, [fact('p-1', { holders: new Set(['checkout-contact']) })])],
			{ status: 'resolved', contactId: 'older-contact' },
			new Map([['older-contact', null]]),
		)
		expect((await run()).counts.accepted).toBe(1)
		expect(deliver).toHaveBeenCalledTimes(1)
	})

	it.each([
		['covered', { status: 'resolved', contactId: 'holder' }, 'covered'],
		['missing', { status: 'missing' }, 'missing'],
		['conflict', { status: 'conflict' }, 'conflict'],
		['another user', { status: 'resolved', contactId: 'theirs' }, 'otherOwner'],
	] as const)('sends nothing when %s', async (_name, answer, count) => {
		const { deliver, run } = rig(
			[purchase(1, [fact('p-1', { holders: new Set(['holder']) })])],
			answer,
			new Map([['theirs', 'user-2']]),
		)
		expect((await run()).counts[count]).toBe(1)
		expect(deliver).not.toHaveBeenCalled()
	})

	it('a dry run counts what is due and sends nothing', async () => {
		const { deliver, run } = rig([purchase(1), purchase(2)])
		expect((await run({ dryRun: true, maxDeliveries: 1 })).counts).toMatchObject(
			{ duePurchases: 2, accepted: 0 },
		)
		expect(deliver).not.toHaveBeenCalled()
	})

	it('stops at the delivery cap, on the last purchase it finished', async () => {
		const { run } = rig([purchase(1), purchase(2), purchase(3)])
		const { next, counts } = await run({ maxDeliveries: 2, pageSize: 3 })
		expect(counts.accepted).toBe(2)
		expect(next).toEqual(purchase(2).cursor)
	})

	it('a short page ends the pass; a full one goes on', async () => {
		const { run } = rig([purchase(1), purchase(2)])
		expect((await run({ pageSize: 3 })).next).toBeNull()
		expect((await run({ pageSize: 2 })).next).toEqual(purchase(2).cursor)
	})

	it('passes over one failure and marks no refused fact', async () => {
		const { deliver, run } = rig([purchase(1), purchase(2), purchase(3)])
		deliver
			.mockRejectedValueOnce(new Error('timeout'))
			.mockResolvedValueOnce({ accepted: 0, rejected: 1 })
		expect((await run()).counts).toMatchObject({
			failed: 1,
			rejected: 1,
			accepted: 1,
		})
		expect((await run()).counts).toMatchObject({ accepted: 2, covered: 1 })
	})

	it('stops after three failures in a row, and still moves on next time', async () => {
		const { deliver, run } = rig(
			[1, 2, 3, 4].map((n) => purchase(n)),
		)
		deliver.mockRejectedValue(new Error('drovr down'))
		expect(await run()).toMatchObject({
			stop: { reason: 'unavailable', holdMs: SWEEP_HOLD_MS },
			next: purchase(2).cursor,
		})
		expect(deliver).toHaveBeenCalledTimes(3)
	})

	it('stops at the first 429 or 503, resuming at that purchase after Retry-After', async () => {
		const { deliver, run } = rig([purchase(1), purchase(2), purchase(3)])
		deliver
			.mockResolvedValueOnce({ accepted: 1, rejected: 0 })
			.mockRejectedValueOnce(new DrovrBackpressureError(429, 40 * 60_000))
		expect(await run()).toMatchObject({
			stop: { reason: 'backpressure', holdMs: 40 * 60_000 },
			next: purchase(1).cursor,
		})
		expect(deliver).toHaveBeenCalledTimes(2)
	})

	it('a refused resolve stops the page before any post', async () => {
		const { deliver, resolve, run } = rig([purchase(1)])
		resolve.mockRejectedValue(new DrovrBackpressureError(503))
		const after = purchase(0).cursor
		expect(await run({ after })).toMatchObject({
			stop: { reason: 'backpressure', holdMs: SWEEP_HOLD_MS },
			next: after,
		})
		expect(resolve).toHaveBeenCalledTimes(1)
		expect(deliver).not.toHaveBeenCalled()
	})

	it('resolves at most 100 addresses at a time, one batch in flight', async () => {
		const { resolve, run } = rig(
			Array.from({ length: 250 }, (_, n) =>
				purchase(n, [fact(`p-${n}`, { email: `o${n}@example.test` })]),
			),
			{ status: 'missing' },
		)
		let inFlight = 0
		resolve.mockImplementation(async (emails) => {
			inFlight += 1
			expect(inFlight).toBe(1)
			await Promise.resolve()
			inFlight -= 1
			return new Map(emails.map((email) => [email, { status: 'missing' }]))
		})
		expect((await run()).counts.missing).toBe(250)
		expect(resolve.mock.calls.map(([emails]) => emails.length)).toEqual([
			100, 100, 50,
		])
	})

	it('waits a second before every post: at most 60 a minute', async () => {
		const { deliver, sleep, run } = rig([purchase(1), purchase(2)])
		await run()
		expect(SWEEP_POST_INTERVAL_MS).toBeGreaterThanOrEqual(1000)
		expect(sleep.mock.calls).toEqual([
			[SWEEP_POST_INTERVAL_MS],
			[SWEEP_POST_INTERVAL_MS],
		])
		for (const n of [0, 1])
			expect(sleep.mock.invocationCallOrder[n]).toBeLessThan(
				deliver.mock.invocationCallOrder[n]!,
			)
	})
})

describe('sweep state', () => {
	it('round-trips the cursor and starts over on an unreadable one', () => {
		const { cursor } = purchase(1)
		expect(decodeSweepCursor(encodeSweepCursor(cursor))).toEqual(cursor)
		for (const stored of ['', '|p', 'nonsense', 'nope|p', undefined])
			expect(decodeSweepCursor(stored)).toBeNull()
	})

	it.each([
		[undefined, 'dry-run'],
		['', 'dry-run'],
		['apply', 'dry-run'],
		['send', 'send'],
		['off', 'off'],
		['Dry-Run ', 'dry-run'],
		['on', 'dry-run'],
	])('mode %s is %s', (value, mode) => {
		expect(sweepModeOf(value)).toBe(mode)
	})

	it('marks survive a client that parses values as JSON', async () => {
		const stored: Record<string, string> = {}
		const parse = (value: string | undefined): unknown => {
			try {
				return JSON.parse(value ?? 'null')
			} catch {
				return value
			}
		}
		const marks = createPurchaseAddressSweepMarks({
			hset: async (key, values) => {
				expect(key).toBe(PURCHASE_ADDRESS_SWEEP_MARKS_KEY)
				Object.assign(stored, values)
			},
			hmget: async (_key, ...fields) =>
				Object.fromEntries(fields.map((field) => [field, parse(stored[field])])),
		})
		await marks.markDelivered('p-1', '12345678')
		expect(await marks.readDelivered(['p-1', 'p-2'])).toEqual(
			new Map([['p-1', '12345678']]),
		)
	})
})

describe('what the sweep puts on the wire', () => {
	it('uses the live path keys, so a repeat on one contact dedupes', async () => {
		const events = [
			...drovrPurchaseRecordedEventsFor(
				{
					purchaseId: 'purch_1',
					productId: 'product-s00zs',
					status: 'Valid',
					totalAmount: '10',
					purchasedAt: '2026-11-02T12:00:00.000Z',
				},
				'contact-minted',
			),
			...(await drovrEntitlementEventsFor(
				{
					change: 'granted',
					entitlementId: 'c5_cc_row',
					userId: 'user-1',
					productId: 'product-ma254',
					viaProductId: 'product-s00zs',
					bundlePolicy: 'c5-includes-crash-course-v1',
					occurredAt: '2026-11-02T12:00:00.000Z',
				},
				'contact-minted',
			)),
		].filter((event) => event.tenantId === 'org-aihero')
		expect(events.map((event) => event.idempotencyKey)).toEqual([
			'aihero:ai-hero:purchase.recorded:purchase:purch_1',
			'aihero:ai-hero:entitlement.granted:c5_cc_row',
		])
	})

	it.each([429, 503])(
		'reads a %s as backpressure on both calls, with Retry-After',
		async (status) => {
			const fetcher = vi.fn(
				async () =>
					new Response('{}', { status, headers: { 'retry-after': '1200' } }),
			) as unknown as typeof fetch
			await expect(
				resolveDrovrContacts({
					emails: ['owner@example.test'],
					config: { baseUrl: 'https://drovr.test', apiKey: 'k' },
					fetcher,
				}),
			).rejects.toMatchObject({ httpStatus: status, retryAfterMs: 1_200_000 })
			await expect(
				deliverResolvedPurchaseEvents({
					events: drovrPurchaseRecordedEventsFor(
						{
							purchaseId: 'purch_1',
							productId: 'product-s00zs',
							status: 'Valid',
							totalAmount: '10',
							purchasedAt: '2026-11-02T12:00:00.000Z',
						},
						'contact-minted',
					),
					config: { ingestUrl: 'https://drovr.test/events', apiKey: 'k' },
					fetcher,
				}),
			).rejects.toBeInstanceOf(DrovrBackpressureError)
		},
	)
})
