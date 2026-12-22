import { describe, expect, it, vi } from 'vitest'

import { drovrEntitlementEventsFor } from '../included-product-entitlement-events'
import {
	deliverResolvedPurchaseEvents,
	DrovrBackpressureError,
	drovrPurchaseRecordedEventsFor,
	resolveBeforeWrite,
	resolveDrovrContacts,
	type DrovrContactResolution,
} from './drovr-purchase-resolve'
import {
	decodeSweepCursor,
	encodeSweepCursor,
	readSweepRequest,
	retryFailedFacts,
	SWEEP_HOLD_MS,
	SWEEP_POST_INTERVAL_MS,
	sweepModeOf,
	sweepPurchaseAddressPage,
	type SweepFact,
	type SweepPorts,
	type SweepPurchase,
	type SweepRetry,
} from './purchase-address-sweep'
import {
	createAddressContacts,
	createPurchaseAddressSweepMarks,
	createPurchaseAddressSweepRetries,
	PURCHASE_ADDRESS_SWEEP_RETRY_TTL_SECONDS,
	settleAddressAnswer,
	PURCHASE_ADDRESS_SWEEP_MARKS_KEY,
} from './purchase-address-sweep-marks'

const fact = (
	reference: string,
	overrides: Partial<SweepFact> = {},
): SweepFact => ({
	kind: 'purchase',
	reference,
	productId: `product-${reference}`,
	ownerUserId: 'user-1',
	email: 'owner@example.test',
	recordedOn: new Map(),
	stillTrue: async () => true,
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
	/** Off: how it runs until drovr ships the read. */
	askDrovr = true,
) {
	const marks = new Map<string, string>()
	/** What drovr's ownership read answers: products, per contact. */
	const drovrOwns = new Map<string, Set<string>>()
	const readOwnership = vi.fn<
		Parameters<NonNullable<SweepPorts['readOwnership']>>,
		ReturnType<NonNullable<SweepPorts['readOwnership']>>
	>(
		async ({ contactIds, productIds }) =>
			new Map(
				contactIds.map((id) => [
					id,
					new Map(
						productIds.map((product) => [
							product,
							drovrOwns.get(id)?.has(product) ? 'owned' : 'not-owned',
						]),
					),
				]),
			),
	)
	const markDelivered = vi.fn(async (reference: string, contactId: string) => {
		marks.set(reference, contactId)
	})
	const deliver = vi.fn(async (events: readonly unknown[]) => ({
		accepted: events.length,
		rejected: 0,
	}))
	const resolve = vi.fn(
		async (emails: readonly string[]) =>
			new Map(emails.map((email) => [email, answer])),
	)
	let retries: SweepRetry[] = []
	const addRetry = vi.fn(async (failed: SweepRetry) => {
		retries = [
			...retries.filter((one) => one.reference !== failed.reference),
			failed,
		]
	})
	const sleep = vi.fn(async (_ms: number) => undefined)
	const ports: SweepPorts = {
		// Pages for real, so a cursor that goes nowhere shows.
		readPage: async ({ after, limit, purchaseIds }) =>
			page
				.filter(
					({ cursor }) =>
						(!after || cursor.createdAt > after.createdAt) &&
						(!purchaseIds || purchaseIds.includes(cursor.purchaseId)),
				)
				.slice(0, limit),
		resolve,
		sleep,
		contactOwners: async () => new Map(owners),
		deliver,
		...(askDrovr ? { readOwnership } : {}),
		readDelivered: async () =>
			new Map([...marks].map(([key, contact]) => [key, new Set([contact])])),
		markDelivered,
		readRetries: async (limit) => retries.slice(0, limit),
		addRetry,
		dropRetry: async (gone) => {
			retries = retries.filter((one) => one.reference !== gone.reference)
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
			grants: true,
			...overrides,
		})
	return {
		deliver,
		drovrOwns,
		markDelivered,
		marks,
		readOwnership,
		resolve,
		run,
		sleep,
		addRetry,
		waiting: () => retries.map((one) => one.reference),
		retry: (overrides: Partial<Parameters<typeof retryFailedFacts>[0]> = {}) =>
			retryFailedFacts({
				ports,
				since: '1970-01-01T00:00:00.000Z',
				until: '2026-12-01T00:00:00.000Z',
				everything: true,
				grants: true,
				...overrides,
			}),
	}
}

describe('purchase address sweep', () => {
	it('tells a contact drovr made after the purchase about it and its included grant, once', async () => {
		const { deliver, run } = rig([
			purchase(1, [fact('p-1'), fact('g-1', { kind: 'grant' })]),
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
			[
				purchase(1, [
					fact('p-1', { recordedOn: new Map([['checkout-contact', ['key']]]) }),
				]),
			],
			{ status: 'resolved', contactId: 'older-contact' },
			new Map([['older-contact', null]]),
		)
		expect((await run()).counts.accepted).toBe(1)
		expect(deliver).toHaveBeenCalledTimes(1)
	})

	it.each([
		['missing', { status: 'missing' }, 'missing'],
		['conflict', { status: 'conflict' }, 'conflict'],
		['another user', { status: 'resolved', contactId: 'theirs' }, 'otherOwner'],
	] as const)('sends nothing when %s', async (_name, answer, count) => {
		const { deliver, run } = rig(
			[purchase(1)],
			answer,
			new Map([['theirs', 'user-2']]),
		)
		expect((await run()).counts[count]).toBe(1)
		expect(deliver).not.toHaveBeenCalled()
	})

	it('a dry run counts what is due and sends nothing', async () => {
		const { deliver, run } = rig([purchase(1), purchase(2)])
		expect(
			(await run({ dryRun: true, maxDeliveries: 1 })).counts,
		).toMatchObject({ duePurchases: 2, accepted: 0 })
		expect(deliver).not.toHaveBeenCalled()
	})

	it('a local ContactEvent is not proof: only a mark or drovr itself is', async () => {
		const recorded = [
			purchase(1, [
				fact('p-1', { recordedOn: new Map([['contact-minted', ['key']]]) }),
			]),
		]
		const unproven = rig(recorded)
		expect((await unproven.run()).counts).toMatchObject({
			covered: 0,
			dueRecorded: 1,
			accepted: 1,
		})

		const held = rig(recorded)
		held.drovrOwns.set('contact-minted', new Set(['product-p-1']))
		expect((await held.run()).counts).toMatchObject({ covered: 1 })
		expect(held.deliver).not.toHaveBeenCalled()
		// Marked from drovr's answer, so the next pass need not ask.
		await held.run()
		expect(held.readOwnership).toHaveBeenCalledTimes(1)
	})

	it.each([
		['no answer', new Map()],
		[
			'unknown',
			new Map([
				['contact-minted', new Map([['product-p-1', 'unknown' as const]])],
			]),
		],
	])('posts nothing when drovr says %s', async (_name, answer) => {
		const { deliver, readOwnership, run } = rig([purchase(1)])
		readOwnership.mockResolvedValue(answer)
		expect((await run()).counts).toMatchObject({ unverified: 1, accepted: 0 })
		expect(deliver).not.toHaveBeenCalled()
	})

	it('a refused ownership read stops the page before any post', async () => {
		const { deliver, readOwnership, run } = rig([purchase(1)])
		readOwnership.mockRejectedValue(new DrovrBackpressureError(429))
		expect(await run()).toMatchObject({
			stop: { reason: 'backpressure' },
			next: null,
		})
		expect(deliver).not.toHaveBeenCalled()
	})

	it('skips and counts a fact that changed between the read and its post', async () => {
		let owner = 'user-1'
		const { deliver, marks, run } = rig([
			purchase(1),
			purchase(2, [fact('p-2', { stillTrue: async () => owner === 'user-1' })]),
		])
		// The second purchase is transferred while the first is being posted.
		deliver.mockImplementationOnce(async () => {
			owner = 'user-2'
			return { accepted: 1, rejected: 0 }
		})
		expect((await run()).counts).toMatchObject({
			duePurchases: 2,
			changed: 1,
			accepted: 1,
		})
		expect(deliver).toHaveBeenCalledTimes(1)
		expect([...marks.keys()]).toEqual(['p-1'])
	})

	it('skips a drovr contact linked to another user while the page was posting', async () => {
		const owners = new Map<string, string | null>([['contact-minted', null]])
		const { deliver, marks, run } = rig(
			[purchase(1), purchase(2)],
			undefined,
			owners,
		)
		deliver.mockImplementationOnce(async () => {
			owners.set('contact-minted', 'user-2')
			return { accepted: 1, rejected: 0 }
		})
		expect((await run()).counts).toMatchObject({
			duePurchases: 2,
			otherOwner: 0,
			changed: 1,
			accepted: 1,
		})
		expect(deliver).toHaveBeenCalledTimes(1)
		expect([...marks.keys()]).toEqual(['p-1'])
	})

	it('accepted, then the mark fails: a rerun does not post or count it again', async () => {
		const { deliver, drovrOwns, markDelivered, run } = rig([purchase(1)])
		deliver.mockImplementation(async () => {
			drovrOwns.set('contact-minted', new Set(['product-p-1']))
			return { accepted: 1, rejected: 0 }
		})
		markDelivered.mockRejectedValueOnce(new Error('redis down'))
		expect((await run()).counts).toMatchObject({ accepted: 1, unmarked: 1 })
		expect((await run()).counts).toMatchObject({
			accepted: 0,
			covered: 1,
			duePurchases: 0,
		})
		expect(deliver).toHaveBeenCalledTimes(1)
	})

	it('a repeat that does go out is the same event, so drovr dedupes it', async () => {
		// The mark failed, and there is no drovr read to catch it.
		const page = [
			purchase(1, [
				fact('p-1', {
					eventsFor: async (contactId) =>
						drovrPurchaseRecordedEventsFor(
							{
								purchaseId: 'purch_1',
								productId: 'product-s00zs',
								status: 'Valid',
								totalAmount: '10',
								purchasedAt: '2026-11-02T12:00:00.000Z',
							},
							contactId,
						).filter((event) => event.tenantId === 'org-aihero'),
				}),
			]),
		]
		const { deliver, markDelivered, run } = rig(
			page,
			undefined,
			undefined,
			false,
		)
		markDelivered.mockRejectedValueOnce(new Error('redis down'))
		expect((await run()).counts).toMatchObject({ accepted: 1, unmarked: 1 })
		expect((await run()).counts).toMatchObject({ accepted: 1, unmarked: 0 })
		expect(deliver.mock.calls[1]).toEqual(deliver.mock.calls[0])
		// Marked now: a third pass leaves it alone.
		expect((await run()).counts).toMatchObject({ accepted: 0, covered: 1 })
		expect(deliver).toHaveBeenCalledTimes(2)
	})

	it('the cap counts facts: a purchase that does not fit waits whole', async () => {
		const withGrants = (n: number) =>
			purchase(n, [
				fact(`p-${n}`),
				fact(`g-${n}a`, { kind: 'grant' }),
				fact(`g-${n}b`, { kind: 'grant' }),
			])
		const { deliver, run } = rig([withGrants(1), withGrants(2)])
		const { next, counts } = await run({ maxDeliveries: 5 })
		expect(deliver).toHaveBeenCalledTimes(3)
		expect(counts).toMatchObject({ purchases: 1, facts: 3, accepted: 3 })
		expect(next).toEqual(withGrants(1).cursor)
	})

	it.each([
		['the start', null],
		['a cursor', purchase(0).cursor],
	])(
		'finishes an oversized first purchase, and the rest, from %s',
		async (_name, start) => {
			const { deliver, run } = rig([
				purchase(
					1,
					['p-1', 'g-1', 'g-2'].map((id) => fact(id)),
				),
				purchase(2),
			])
			const first = await run({ after: start, maxDeliveries: 2 })
			// Not done, though the cursor has not moved.
			expect(first).toMatchObject({ done: false, next: start })
			const second = await run({ after: first.next, maxDeliveries: 2 })
			expect(second).toMatchObject({ done: true, counts: { accepted: 2 } })
			expect(deliver).toHaveBeenCalledTimes(4)
		},
	)

	it('stops at the delivery cap, on the last purchase it finished', async () => {
		const { run } = rig([purchase(1), purchase(2), purchase(3)])
		const { next, counts } = await run({ maxDeliveries: 2, pageSize: 3 })
		expect(counts.accepted).toBe(2)
		expect(next).toEqual(purchase(2).cursor)
	})

	it('a short page ends the pass; a full one goes on', async () => {
		const { run } = rig([purchase(1), purchase(2)])
		expect((await run({ pageSize: 3 })).done).toBe(true)
		expect(await run({ pageSize: 2 })).toMatchObject({
			done: false,
			next: purchase(2).cursor,
		})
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
		const { deliver, run } = rig([1, 2, 3, 4].map((n) => purchase(n)))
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
			.mockRejectedValueOnce(new DrovrBackpressureError(429, 90 * 60_000))
		expect(await run()).toMatchObject({
			stop: { reason: 'backpressure', holdMs: 90 * 60_000 },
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

describe('facts whose post failed', () => {
	it('are kept when the cursor passes them, and tried first next time', async () => {
		const { deliver, retry, run, waiting } = rig([purchase(1), purchase(2)])
		deliver.mockRejectedValueOnce(new Error('timeout'))
		expect(await run()).toMatchObject({
			done: true,
			counts: { failed: 1, accepted: 1 },
		})
		expect(waiting()).toEqual(['p-1'])

		expect((await retry()).counts).toMatchObject({ retried: 1, accepted: 1 })
		expect(waiting()).toEqual([])
		expect((await retry()).counts.retried).toBe(0)
	})

	it('hold the cursor back when they cannot be recorded', async () => {
		const { addRetry, deliver, run } = rig([purchase(1)])
		deliver.mockRejectedValue(new Error('timeout'))
		addRetry.mockRejectedValue(new Error('redis down'))
		await expect(run()).rejects.toThrow('redis down')
	})

	it('are capped per run, and a bad one goes to the back of the line', async () => {
		const pages = [1, 2, 3].map((n) => purchase(n))
		const { addRetry, deliver, retry, waiting } = rig(pages)
		for (const { cursor } of pages)
			await addRetry({
				purchaseId: cursor.purchaseId,
				reference: cursor.purchaseId,
			})
		deliver.mockRejectedValueOnce(new Error('timeout'))
		expect((await retry({ maxDeliveries: 2 })).counts).toMatchObject({
			retried: 2,
			failed: 1,
			accepted: 1,
		})
		expect(waiting()).toEqual(['p-3', 'p-1'])
	})

	it('three bad ones do not stop the page after them; backpressure does', async () => {
		const pages = [1, 2, 3, 4].map((n) => purchase(n))
		const { addRetry, deliver, retry, waiting } = rig(pages)
		for (const { cursor } of pages)
			await addRetry({
				purchaseId: cursor.purchaseId,
				reference: cursor.purchaseId,
			})
		deliver.mockRejectedValue(new Error('timeout'))
		expect((await retry()).stop).toBeUndefined()
		expect(deliver).toHaveBeenCalledTimes(3)
		expect(waiting()).toHaveLength(4)

		deliver.mockRejectedValue(new DrovrBackpressureError(429))
		expect((await retry()).stop?.reason).toBe('backpressure')
		expect(deliver).toHaveBeenCalledTimes(4)
		expect(waiting()).toHaveLength(4)
	})

	it('leave when the fact is gone, but not because a range missed it', async () => {
		const { addRetry, deliver, retry, waiting } = rig([])
		await addRetry({ purchaseId: 'p-9', reference: 'p-9' })
		await retry({ everything: false })
		expect(waiting()).toEqual(['p-9'])
		await retry()
		expect(waiting()).toEqual([])
		expect(deliver).not.toHaveBeenCalled()
	})

	it('wait while drovr has a conflict at the address', async () => {
		const { addRetry, deliver, retry, waiting } = rig([purchase(1)], {
			status: 'conflict',
		})
		await addRetry({ purchaseId: 'p-1', reference: 'p-1' })
		expect((await retry()).counts).toMatchObject({ conflict: 1, retried: 0 })
		expect(waiting()).toEqual(['p-1'])
		expect(deliver).not.toHaveBeenCalled()
	})

	it('outlive the 90-day window in Redis, oldest try first', async () => {
		const scores = new Map<string, number>()
		const expire = vi.fn(async (_key: string, _seconds: number) => 1)
		let clock = 0
		const retries = createPurchaseAddressSweepRetries(
			{
				zadd: async (_key, { score, member }) => scores.set(member, score),
				zrange: async (_key, start, stop) =>
					[...scores.keys()]
						.sort((a, b) => scores.get(a)! - scores.get(b)!)
						.slice(start, stop + 1),
				zrem: async (_key, member) => scores.delete(member),
				zcard: async () => scores.size,
				expire,
			},
			() => (clock += 1),
		)
		const one = { purchaseId: 'p-1', reference: 'ai-hero:purchase:p-1' }
		const two = { purchaseId: 'p-1', reference: 'ai-hero:entitlement:g:t' }
		await retries.addRetry(one)
		await retries.addRetry(two)
		await retries.addRetry(one)
		expect(await retries.readRetries(5)).toEqual([two, one])
		expect(await retries.readRetries(1)).toEqual([two])
		expect(PURCHASE_ADDRESS_SWEEP_RETRY_TTL_SECONDS).toBeGreaterThan(90 * 86400)
		expect(expire).toHaveBeenLastCalledWith(
			expect.any(String),
			PURCHASE_ADDRESS_SWEEP_RETRY_TTL_SECONDS,
		)
		await retries.dropRetry(two)
		expect(await retries.waiting()).toBe(1)
	})
})

describe('a request', () => {
	const now = Date.parse('2026-12-01T00:00:00.000Z')
	it.each([
		[{ apply: true }, 'apply-needs-a-range'],
		[{ apply: true, since: '2026-08-21' }, 'apply-needs-a-range'],
		[{ apply: true, since: 'nope', until: '2026-08-22' }, 'bad-range'],
		[{ since: '2026-08-22', until: '2026-08-21' }, 'bad-range'],
		[
			{ apply: true, since: '2026-08-01', until: '2026-09-02' },
			'apply-range-over-31-days',
		],
	])('%j is refused', (request, reason) => {
		expect(readSweepRequest(request, now)).toEqual({ ok: false, reason })
	})

	it('posts only when it says apply, and counts 90 days by default', () => {
		const range = { since: '2026-08-21', until: '2026-08-22' }
		expect(readSweepRequest({ ...range, apply: true }, now)).toEqual({
			ok: true,
			dryRun: false,
			since: '2026-08-21T00:00:00.000Z',
			until: '2026-08-22T00:00:00.000Z',
		})
		expect(readSweepRequest({}, now)).toEqual({
			ok: true,
			dryRun: true,
			since: '2026-09-02T00:00:00.000Z',
			until: '2026-11-30T23:00:00.000Z',
		})
	})
})

describe('one fact that throws', () => {
	it.each(['eventsFor', 'stillTrue'] as const)(
		'in %s goes to the retry set and the page goes on',
		async (broken) => {
			const { deliver, run, waiting } = rig([
				purchase(1, [
					fact('p-1', {
						[broken]: async () => {
							throw new Error('unreadable row')
						},
					}),
				]),
				purchase(2),
			])
			expect(await run()).toMatchObject({
				done: true,
				next: purchase(2).cursor,
				counts: { failed: 1, accepted: 1 },
			})
			expect(waiting()).toEqual(['p-1'])
			expect(deliver).toHaveBeenCalledTimes(1)
		},
	)
})

describe('with grant events off', () => {
	it('leaves grants alone, counted, and keeps the ones waiting', async () => {
		const page = [purchase(1, [fact('p-1'), fact('g-1', { kind: 'grant' })])]
		const { addRetry, deliver, retry, run, waiting } = rig(page)
		await addRetry({ purchaseId: 'p-1', reference: 'g-1' })
		expect((await retry({ grants: false })).counts).toMatchObject({
			grantsOff: 1,
			retried: 0,
		})
		expect(waiting()).toEqual(['g-1'])
		expect((await run({ grants: false })).counts).toMatchObject({
			facts: 1,
			grantsOff: 1,
			accepted: 1,
		})
		expect(deliver.mock.calls.map(([events]) => events[0])).toEqual([
			{ reference: 'p-1', contactId: 'contact-minted' },
		])
	})
})

describe('sweep state', () => {
	it('holds past the next scheduled run, 30 minutes on', () => {
		expect(SWEEP_HOLD_MS).toBeGreaterThan(30 * 60_000)
	})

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
				Object.fromEntries(
					fields.map((field) => [field, parse(stored[field])]),
				),
		})
		await marks.markDelivered('p-1', '12345678')
		expect(await marks.readDelivered(['p-1', 'p-2'])).toEqual(
			new Map([['p-1', new Set(['12345678'])]]),
		)
		// The owner's address moved: both contacts have the fact, so both stay.
		await marks.markDelivered('p-1', 'contact-2')
		await marks.markDelivered('p-1', '12345678')
		expect((await marks.readDelivered(['p-1'])).get('p-1')).toEqual(
			new Set(['12345678', 'contact-2']),
		)
	})
})

describe('the contact found before the local write', () => {
	const redis = () => {
		const stored = new Map<string, unknown>()
		return {
			stored,
			contacts: createAddressContacts({
				hget: async (_key, field) => stored.get(field) ?? null,
				hset: async (_key, values) => {
					for (const [field, value] of Object.entries(values))
						stored.set(field, value)
				},
			}),
		}
	}
	const found = { status: 'resolved', contactId: 'contact-1' } as const
	const conflict = { status: 'conflict' } as const

	it('answers a later conflict, for the same purchase and address only', async () => {
		const { contacts, stored } = redis()
		const settle = (
			purchaseId: string,
			email: string,
			answer: DrovrContactResolution,
		) => settleAddressAnswer(purchaseId, email, answer, contacts)
		expect(await settle('p-1', 'Owner@Example.test ', conflict)).toBe(conflict)
		expect(await settle('p-1', 'Owner@Example.test ', found)).toBe(found)
		expect(await settle('p-1', 'owner@example.test', conflict)).toEqual(found)
		expect(await settle('p-2', 'owner@example.test', conflict)).toBe(conflict)
		expect(await settle('p-1', 'other@example.test', conflict)).toBe(conflict)
		expect([...stored.keys()].join()).not.toContain('@')
	})

	it('a Redis failure leaves the answer as it was', async () => {
		const down = async () => {
			throw new Error('redis down')
		}
		const contacts = { remember: down, recall: down }
		for (const answer of [found, conflict])
			expect(
				await settleAddressAnswer('p-1', 'a@b.test', answer, contacts),
			).toBe(answer)
	})
})

describe('the lookup before a local write', () => {
	it('is tried three times, but not again after a 429', async () => {
		const sleep = vi.fn(async (_ms: number) => undefined)
		const blip = vi
			.fn()
			.mockRejectedValueOnce(new DrovrBackpressureError(503))
			.mockRejectedValueOnce(new Error('timeout'))
			.mockResolvedValue('found')
		expect(await resolveBeforeWrite(blip, sleep)).toBe('found')
		expect(blip).toHaveBeenCalledTimes(3)

		const busy = vi.fn().mockRejectedValue(new DrovrBackpressureError(429))
		await expect(resolveBeforeWrite(busy, sleep)).rejects.toThrow()
		expect(busy).toHaveBeenCalledTimes(1)

		const down = vi.fn().mockRejectedValue(new Error('down'))
		await expect(resolveBeforeWrite(down, sleep)).rejects.toThrow('down')
		expect(down).toHaveBeenCalledTimes(3)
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
