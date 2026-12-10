import { describe, expect, it, vi } from 'vitest'

const replayBeforeDrovrBirths = vi.hoisted(() => vi.fn(async () => new Set<string>()))
vi.mock('./contact-ownership-replay-live', () => ({ replayBeforeDrovrBirths }))

import {
	drovrOutboxDedupeKey,
	outboxEntryForEvent,
	type DrovrOutboxRow,
} from './drovr-outbox'
import {
	DROVR_RELEASED_BY_STRAGGLER,
	DROVR_SETTLED_BY_STRAGGLER,
	settleOrHoldStragglerStops,
} from './drovr-outbox-contact-sync'
import { postDrovrOutboxRow } from './drovr-outbox-replay-post'
import {
	deliverBatchOrThrow,
	isNeverBornOwnerStop,
	type DrovrBatchOutcome,
} from './drovr-shadow-delivery'
import {
	deliverDrovrShadowEvent,
	DROVR_SHADOW_TENANT_ID,
	type DrovrShadowEvent,
} from './drovr-shadow-emitter'
import {
	DROVR_IDEMPOTENCY_KEY_CONFLICT,
	drovrProblemCodes,
	drovrStopVerdict,
	isColdStartUnhandledProblem,
	isEventNotLiveProblem,
	isHeldStopRefusal,
	isIdempotencyKeyConflictProblem,
	type DrovrStopVerdict,
} from './drovr-stop-verdict'

/**
 * Row 204c: one drovr answer to a stop gets one behaviour on every path.
 * Each case is sent through the single post, a whole-batch answer, a batch
 * item, the replay and the straggler retry, and each path's result is read
 * back as landed, released, pending or held.
 */

const config = { ingestUrl: 'https://drovr.test/events', apiKey: 'k' }

const stop = (
	type: DrovrShadowEvent['type'],
	journeyId: DrovrShadowEvent['journeyId'],
	idempotencyKey: string,
): DrovrShadowEvent => ({
	tenantId: 'org-aihero',
	contactId: 'contact-1',
	journeyId,
	type,
	occurredAt: '2026-09-30T05:00:00.000Z',
	idempotencyKey,
})

const directoryUnsubscribe = stop(
	'contact.unsubscribed',
	'contact-directory',
	'aihero:stop:unsubscribe:1',
)
const ownerUnsubscribe = stop(
	'contact.unsubscribed',
	'crash-course-evergreen-offer',
	'owner:aihero:stop:unsubscribe:1',
)
// The prod shape (Opus M1): an owner copy of a purchase on value-path.
const ownerPurchase = stop(
	'purchase.recorded',
	'value-path-skills-course',
	'owner:aihero:ai-hero:purchase.recorded:1',
)
const evergreenOwnerPurchase: DrovrShadowEvent = {
	...ownerPurchase,
	journeyId: 'crash-course-evergreen-offer',
}
const purchase = stop(
	'purchase.recorded',
	'value-path-skills-course',
	'aihero:ai-hero:purchase.recorded:1',
)

/**
 * `error` is served text: drovr puts it in an actor body's `error` (a batch
 * item's detail) and here in the single route's title and detail. The rule
 * must never read it.
 */
type Answer = {
	status: number | 'timeout'
	problem?: Record<string, unknown>
	error?: string
}

const problem = (slug: string, status: number) => ({
	type: `urn:drovr:problem:${slug}`,
	status,
})
const NEVER_BORN = problem('contact-never-born', 409)
const COLD_START = problem('cold-start-unhandled', 409)
const NOT_LIVE = problem('event-not-live', 409)
const ENTRY_OFF = problem('journey-entry-off', 409)
const entryOffAnswer = { status: 409, problem: ENTRY_OFF, error: 'x' }
// drovr #635 (row 209): the key already holds another event type.
const KEY_CONFLICT = problem(DROVR_IDEMPOTENCY_KEY_CONFLICT, 409)
// drovr #635's conflict text echoes the key.
const echoedKey = (token: string) =>
	`The idempotencyKey owner:aihero:${token}:1 already holds a contact.created event, and this one is contact.unsubscribed.`

const CASES: [string, DrovrShadowEvent, Answer, DrovrStopVerdict][] = [
	['202', ownerPurchase, { status: 202 }, 'landed'],
	[
		'409 journey-entry-off',
		evergreenOwnerPurchase,
		entryOffAnswer,
		'released',
	],
	[
		'409 actor-rejected',
		evergreenOwnerPurchase,
		{
			status: 409,
			problem: problem('actor-rejected', 409),
			error: 'journey-entry-off',
		},
		'held',
	],
	[
		'409 journey-entry-off without an owner key',
		{ ...evergreenOwnerPurchase, idempotencyKey: purchase.idempotencyKey },
		entryOffAnswer,
		'held',
	],
	[
		'409 journey-entry-off on another journey',
		ownerPurchase,
		entryOffAnswer,
		'held',
	],
	[
		'409 journey-entry-off on the directory',
		{ ...evergreenOwnerPurchase, journeyId: 'contact-directory' },
		entryOffAnswer,
		'held',
	],
	[
		'409 journey-entry-off on an unsubscribe',
		ownerUnsubscribe,
		entryOffAnswer,
		'held',
	],
	['500', ownerPurchase, { status: 500 }, 'pending'],
	['503', directoryUnsubscribe, { status: 503 }, 'pending'],
	['a timeout', ownerUnsubscribe, { status: 'timeout' }, 'pending'],
	['408', directoryUnsubscribe, { status: 408 }, 'pending'],
	['429', ownerPurchase, { status: 429 }, 'pending'],
	['429', purchase, { status: 429 }, 'pending'],
	[
		'409 event-not-live',
		purchase,
		{ status: 409, problem: NOT_LIVE },
		'pending',
	],
	// The hawk (2026-09-30): drovr says "do not retry" a cold-start, so a
	// stop off the directory is held, not retried.
	[
		'409 cold-start',
		ownerPurchase,
		{ status: 409, problem: COLD_START },
		'held',
	],
	['409 cold-start', purchase, { status: 409, problem: COLD_START }, 'held'],
	[
		'409 cold-start',
		directoryUnsubscribe,
		{ status: 409, problem: COLD_START },
		'landed',
	],
	[
		'409 never-born',
		ownerPurchase,
		{ status: 409, problem: NEVER_BORN },
		'released',
	],
	[
		'409 never-born',
		ownerUnsubscribe,
		{ status: 409, problem: NEVER_BORN },
		'released',
	],
	[
		'409 never-born',
		directoryUnsubscribe,
		{ status: 409, problem: NEVER_BORN },
		'held',
	],
	['409 never-born', purchase, { status: 409, problem: NEVER_BORN }, 'held'],
	[
		'409 never-born',
		{
			...directoryUnsubscribe,
			idempotencyKey: 'owner:aihero:stop:unsubscribe:1',
		},
		{ status: 409, problem: NEVER_BORN },
		'held',
	],
	// Held by its code on every path, the directory stop included (whose
	// cold-start lands), and never released as an owner copy's never-born.
	[
		'409 idempotency-key conflict',
		directoryUnsubscribe,
		{ status: 409, problem: KEY_CONFLICT },
		'held',
	],
	[
		'409 idempotency-key conflict',
		ownerPurchase,
		{ status: 409, problem: KEY_CONFLICT },
		'held',
	],
	[
		'404 contact-not-found',
		purchase,
		{ status: 404, problem: problem('contact-not-found', 404) },
		'held',
	],
	[
		'400 malformed',
		ownerPurchase,
		{ status: 400, problem: problem('malformed-event', 400) },
		'held',
	],
	[
		'401',
		directoryUnsubscribe,
		{ status: 401, problem: problem('invalid-access-token', 401) },
		'held',
	],
	[
		'422',
		ownerUnsubscribe,
		{ status: 422, problem: problem('unprocessable', 422) },
		'held',
	],
	// Poisoned text (Sonnet 2, 201g-f2 round 2): a served text naming
	// another code, as drovr's conflict echoes a key, picks no rule on any
	// path. Before, the batch item and the straggler released, landed or
	// retried these by a substring.
	...(
		[
			[ownerUnsubscribe, 'cold-start-never-born'],
			[directoryUnsubscribe, 'cold-start-unhandled'],
			[ownerUnsubscribe, 'event-not-live'],
		] as const
	).map(
		([event, token]): [string, DrovrShadowEvent, Answer, DrovrStopVerdict] => [
			`409 idempotency-key conflict whose key contains ${token}`,
			event,
			{ status: 409, problem: KEY_CONFLICT, error: echoedKey(token) },
			'held',
		],
	),
	...(
		[
			[ownerUnsubscribe, 'cold-start-never-born'],
			[directoryUnsubscribe, 'cold-start-unhandled'],
			[ownerPurchase, 'event-not-live'],
		] as const
	).map(
		([event, token]): [string, DrovrShadowEvent, Answer, DrovrStopVerdict] => [
			`400 malformed whose text says ${token}`,
			event,
			{
				status: 400,
				problem: problem('malformed-event', 400),
				error: `not a ${token}: the event is malformed`,
			},
			'held',
		],
	),
]

const fetcherFor = (answer: Answer) =>
	vi.fn(async () => {
		if (answer.status === 'timeout')
			throw new Error('The operation was aborted')
		return new Response(
			JSON.stringify({
				...answer.problem,
				...(answer.error ? { title: answer.error, detail: answer.error } : {}),
			}),
			{ status: answer.status },
		)
	})

/**
 * drovr's own item for the answer, as `deliverBatchItem` (drovr
 * apps/api/src/events.ts:780-816) builds it. An actor refusal's `detail` is
 * the actor's `{code, error}` body as a string, with no status; only the
 * single route turns the code into a problem object. event-not-live and an
 * ingress transient (drovr's 408/429 for one item) come back `failed`.
 */
const ACTOR_CODES: Record<string, string> = {
	'contact-never-born': 'cold-start-never-born',
	'cold-start-unhandled': 'cold-start-unhandled',
}

const actorBody = (code: string, event: DrovrShadowEvent, error?: string) =>
	JSON.stringify({
		code,
		error:
			error ??
			`Contact ${event.contactId} has no actor on journey ${event.journeyId}, and ${event.type} does not start one; refusing the cold start`,
	})

const drovrItemFor = (answer: Answer, event: DrovrShadowEvent) => {
	if (answer.status === 'timeout') throw new Error('unreachable')
	if (answer.status < 300) return { index: 0, status: 'accepted' }
	if (answer.status >= 500)
		return {
			index: 0,
			status: 'failed',
			detail: `actor answered ${answer.status}`,
		}
	if (answer.status === 408 || answer.status === 429)
		return {
			index: 0,
			status: 'failed',
			detail:
				'the platform failed this event for a moment (ingress-transient); replay it after 5 seconds',
		}
	const slug = String(answer.problem?.type ?? '').replace(
		'urn:drovr:problem:',
		'',
	)
	if (slug === 'event-not-live')
		return {
			index: 0,
			status: 'failed',
			// drovr's real reason (engine-core EventNotLiveError) carries a colon
			// of its own: the code is only what comes before the first one.
			detail: `event-not-live: Contact ${event.contactId}'s ${event.journeyId} actor is pinned to version 1, which does not handle ${event.type}; version 2 does. Nothing was recorded: send the same event again after this actor migrates`,
		}
	return {
		index: 0,
		status: 'rejected',
		detail: actorBody(ACTOR_CODES[slug] ?? slug, event, answer.error),
	}
}

/** A batch 200 whose one item carries drovr's real item for the answer. */
const itemFetcherFor = (answer: Answer, event: DrovrShadowEvent) =>
	vi.fn(async () => {
		if (answer.status === 'timeout')
			throw new Error('The operation was aborted')
		const item = drovrItemFor(answer, event)
		return new Response(
			JSON.stringify({
				accepted: item.status === 'accepted' ? 1 : 0,
				rejected: item.status === 'rejected' ? 1 : 0,
				failed: item.status === 'failed' ? 1 : 0,
				results: [item],
			}),
			{ status: 200 },
		)
	})

const wholeBatchFetcherFor = (answer: Answer, event: DrovrShadowEvent) =>
	answer.status !== 'timeout' && answer.status < 300
		? itemFetcherFor(answer, event)
		: fetcherFor(answer)

const quiet = vi.fn()

const single = async (event: DrovrShadowEvent, answer: Answer) => {
	const outcome = await deliverDrovrShadowEvent({
		clampAt: Date.now(),
		event,
		config,
		fetcher: fetcherFor(answer),
	})
	if (outcome.status === 'accepted') return 'landed'
	if (outcome.status === 'failed') return 'pending'
	return isNeverBornOwnerStop(event, outcome) ? 'released' : 'held'
}

/** A batch answer read as the bulk lane and the straggler do. */
const readBatch = (
	outcome: DrovrBatchOutcome,
): DrovrStopVerdict | undefined => {
	if (outcome.deferred?.length) return 'pending'
	const refusal = outcome.refused?.[0]
	if (refusal) return isHeldStopRefusal(refusal) ? 'held' : 'released'
	return outcome.accepted === 1 ? 'landed' : undefined
}

const batch = async (
	event: DrovrShadowEvent,
	fetcher: typeof fetch,
	deferNotLive = false,
) => {
	try {
		return readBatch(
			await deliverBatchOrThrow({
				clampAt: Date.now(),
				events: [event],
				config,
				fetcher,
				warn: quiet,
				deferNotLive,
			}),
		)
	} catch {
		// A throw is a retry of the chunk: the stop stays owed.
		return 'pending'
	}
}

const asRow = (event: DrovrShadowEvent): DrovrOutboxRow => {
	const entry = outboxEntryForEvent(event, 'live')
	return {
		...entry,
		id: 'row-1',
		dedupeKey: drovrOutboxDedupeKey('t', entry),
		target: 't',
		status: 'pending',
		attempts: 0,
		lastStatus: null,
		lastError: null,
		firstFailedAt: '2026-09-30T05:00:00.000Z',
		nextAttemptAt: '2026-09-30T05:00:00.000Z',
		lastAttemptAt: null,
		deliveredAt: null,
		releasedAt: null,
		createdAt: '2026-09-30T05:00:00.000Z',
	}
}

const replay = async (event: DrovrShadowEvent, answer: Answer) => {
	const outcome = await postDrovrOutboxRow(asRow(event), {
		readBirthOptOuts: async () => [],
		info: vi.fn(),
		ingestUrl: config.ingestUrl,
		apiKeyFor: () => config.apiKey,
		deliver: (args) =>
			deliverDrovrShadowEvent({ ...args, fetcher: fetcherFor(answer) }),
		fanOut: async (events) => [...events],
		isNeverBornOwnerStop,
	})
	// The replay holds a rejected stop row (drovr-outbox.ts).
	return {
		delivered: 'landed',
		settled: 'released',
		failed: 'pending',
		rejected: 'held',
	}[outcome.kind]
}

const straggler = async (event: DrovrShadowEvent, answer: Answer) => {
	const hold = vi.fn(async (_entries: unknown, _reason: string) => ({
		status: 'outboxed' as const,
		count: 1,
	}))
	const settle = vi.fn(async (_entries: unknown, _note: string) => ({
		status: 'settled' as const,
		count: 1,
	}))
	let answered: DrovrBatchOutcome
	try {
		answered = await deliverBatchOrThrow({
			clampAt: Date.now(),
			events: [event],
			config,
			fetcher: itemFetcherFor(answer, event),
			warn: quiet,
			deferNotLive: true,
		})
	} catch {
		return 'pending'
	}
	await settleOrHoldStragglerStops([event], answered, {
		hold: hold as never,
		settle: settle as never,
	})
	if (hold.mock.calls.length > 0) return 'held'
	const note = settle.mock.calls[0]?.[1]
	if (note === DROVR_RELEASED_BY_STRAGGLER) return 'released'
	if (note === DROVR_SETTLED_BY_STRAGGLER) return 'landed'
	return 'pending'
}

describe('row 204c: one stop rule on every path', () => {
	it.each(CASES)(
		'%s on %j: the same behaviour on the single post, a whole batch, a batch item, the replay and the straggler retry',
		async (_, event, answer, expected) => {
			if (answer.status !== 'timeout')
				expect(
					drovrStopVerdict(event, {
						httpStatus: answer.status,
						problem: answer.problem,
					}),
				).toBe(expected)
			expect({
				single: await single(event, answer),
				wholeBatch: await batch(event, wholeBatchFetcherFor(answer, event)),
				batchItem: await batch(event, itemFetcherFor(answer, event)),
				replay: await replay(event, answer),
				straggler: await straggler(event, answer),
			}).toEqual({
				single: expected,
				// A whole-batch 404 or 405 is a drovr with no batch ingress, not an
				// answer about the events: the chunk retries, and the replay posts
				// the stop alone and holds it there. The gate is closed throughout.
				wholeBatch: answer.status === 404 ? 'pending' : expected,
				batchItem: expected,
				replay: expected,
				straggler: expected,
			})
		},
	)

	it.each([
		{ httpStatus: 409, problem: ENTRY_OFF },
		{ httpStatus: 400, problem: '{"code":"journey-entry-off","error":"x"}' },
	])('releases an evergreen owner purchase refused for entry-off: %j', (answer) => {
		expect(drovrStopVerdict(evergreenOwnerPurchase, answer)).toBe('released')
		expect(
			isHeldStopRefusal({ event: evergreenOwnerPurchase, ...answer }),
		).toBe(false)
	})

	it.each([408, 429, 503])(
		'keeps a journey-entry-off purchase stop pending on HTTP %i',
		(httpStatus) => {
			expect(
				drovrStopVerdict(evergreenOwnerPurchase, {
					httpStatus,
					problem: ENTRY_OFF,
				}),
			).toBe('pending')
		},
	)

	it('keeps event-not-live pending even when journey-entry-off is also present', () => {
		expect(
			drovrStopVerdict(evergreenOwnerPurchase, {
				httpStatus: 409,
				problem: { ...NOT_LIVE, code: 'journey-entry-off' },
			}),
		).toBe('pending')
	})

	it('holds a journey-entry-off purchase stop on HTTP 422', () => {
		expect(
			drovrStopVerdict(evergreenOwnerPurchase, {
				httpStatus: 422,
				problem: problem('journey-entry-off', 422),
			}),
		).toBe('held')
	})

	it('holds a journey-entry-off purchase stop outside the authority tenant', () => {
		expect(
			drovrStopVerdict(
				{ ...evergreenOwnerPurchase, tenantId: DROVR_SHADOW_TENANT_ID },
				{ httpStatus: 409, problem: ENTRY_OFF },
			),
		).toBe('held')
	})

	it.each([KEY_CONFLICT, COLD_START])(
		'preserves the held verdict when entry-off also appears with %j',
		(problem) => {
			expect(
				drovrStopVerdict(evergreenOwnerPurchase, {
					httpStatus: 409,
					problem: { ...problem, code: 'journey-entry-off' },
				}),
			).toBe('held')
		},
	)

	it('reads no status as pending: a network error or a timeout', () => {
		expect(drovrStopVerdict(ownerPurchase, {})).toBe('pending')
	})

	it('leaves facts on their own rules: a 429, a 408 or a cold-start on a fact is refused, not retried', async () => {
		const fact: DrovrShadowEvent = {
			...ownerPurchase,
			type: 'contact.created',
			idempotencyKey: 'aihero:fact:1',
		}
		for (const answer of [
			{ status: 429 },
			{ status: 408 },
			{ status: 409, problem: COLD_START },
		]) {
			const outcome = await deliverDrovrShadowEvent({
				clampAt: Date.now(),
				event: fact,
				config,
				fetcher: fetcherFor(answer),
			})
			expect(outcome.status).toBe('rejected')
			const answered = await deliverBatchOrThrow({
				clampAt: Date.now(),
				events: [fact],
				config,
				fetcher: fetcherFor(answer),
				warn: quiet,
			})
			expect(answered).toMatchObject({ accepted: 0, rejected: 1 })
			expect(isHeldStopRefusal(answered.refused![0]!)).toBe(false)
		}
	})

	it.each([
		['its own text', undefined],
		// A key echoing a deferral reason must not defer it (Sonnet 2).
		['text echoing event-not-live', echoedKey('event-not-live')],
		['text echoing cold-start-unhandled', echoedKey('cold-start-unhandled')],
	])(
		'refuses a fact whose key holds another event (drovr #635), with %s, final on every path: never retried, deferred or delivered',
		async (_, error) => {
			const fact: DrovrShadowEvent = {
				...ownerPurchase,
				type: 'contact.created',
				idempotencyKey: 'aihero:fact:conflict',
			}
			const answer: Answer = { status: 409, problem: KEY_CONFLICT, error }
			const outcome = await deliverDrovrShadowEvent({
				clampAt: Date.now(),
				event: fact,
				config,
				fetcher: fetcherFor(answer),
			})
			expect(outcome.status).toBe('rejected')
			for (const fetcher of [
				fetcherFor(answer),
				itemFetcherFor(answer, fact),
			]) {
				const answered = await deliverBatchOrThrow({
					clampAt: Date.now(),
					events: [fact],
					config,
					fetcher,
					warn: quiet,
					deferNotLive: true,
				})
				expect(answered).toMatchObject({ accepted: 0, rejected: 1 })
				expect(answered).not.toHaveProperty('deferred')
				expect(
					isIdempotencyKeyConflictProblem(answered.refused![0]!.problem),
				).toBe(true)
			}
			const replayed = await postDrovrOutboxRow(
				{
					...outboxEntryForEvent(fact, 'live'),
					firstFailedAt: '2026-09-30T05:00:00.000Z',
				} as DrovrOutboxRow,
				{
					readBirthOptOuts: async () => [],
					info: vi.fn(),
					ingestUrl: config.ingestUrl,
					apiKeyFor: () => config.apiKey,
					deliver: (args) =>
						deliverDrovrShadowEvent({ ...args, fetcher: fetcherFor(answer) }),
					fanOut: async (events) => [...events],
					isNeverBornOwnerStop,
				},
			)
			expect(replayed).toMatchObject({ kind: 'rejected', httpStatus: 409 })
		},
	)

	it("holds a stop by the conflict's code: served text naming another code can't release or land it", () => {
		// A batch item's detail is a string; every rule reads only its code.
		const detail = (error: string) =>
			JSON.stringify({ code: DROVR_IDEMPOTENCY_KEY_CONFLICT, error })
		expect(
			drovrStopVerdict(ownerUnsubscribe, {
				httpStatus: 409,
				problem: detail(
					'not a cold-start-never-born: the key holds another event',
				),
			}),
		).toBe('held')
		expect(
			drovrStopVerdict(directoryUnsubscribe, {
				httpStatus: 409,
				problem: detail(
					'not a cold-start-unhandled: the key holds another event',
				),
			}),
		).toBe('held')
	})

	it('reads a problem by its code only: the type slug, the code, or a batch detail string, never its title, detail or hint', () => {
		expect(drovrProblemCodes(KEY_CONFLICT)).toEqual([
			DROVR_IDEMPOTENCY_KEY_CONFLICT,
		])
		expect(drovrProblemCodes({ code: DROVR_IDEMPOTENCY_KEY_CONFLICT })).toEqual(
			[DROVR_IDEMPOTENCY_KEY_CONFLICT],
		)
		expect(
			drovrProblemCodes(
				JSON.stringify({ code: DROVR_IDEMPOTENCY_KEY_CONFLICT, error: 'x' }),
			),
		).toEqual([DROVR_IDEMPOTENCY_KEY_CONFLICT])
		expect(drovrProblemCodes(` ${DROVR_IDEMPOTENCY_KEY_CONFLICT} `)).toEqual([
			DROVR_IDEMPOTENCY_KEY_CONFLICT,
		])
		// drovr's `<code>: <reason>` item detail: the code is the text before
		// the first colon, and nothing after it is read.
		expect(
			drovrProblemCodes('event-not-live: contact.unsubscribed is not live'),
		).toEqual(['event-not-live'])
		expect(
			isEventNotLiveProblem('event-not-live: contact.unsubscribed is not live'),
		).toBe(true)
		expect(
			isColdStartUnhandledProblem('cold-start-unhandled: no directory actor'),
		).toBe(true)
		expect(
			isEventNotLiveProblem('malformed-event: not an event-not-live'),
		).toBe(false)
		expect(isEventNotLiveProblem('the key event-not-live:1 is taken')).toBe(
			false,
		)
		expect(
			isColdStartUnhandledProblem({
				type: 'urn:drovr:problem:malformed-event',
				detail: 'cold-start-unhandled',
			}),
		).toBe(false)
		const servedText = {
			type: 'urn:drovr:problem:malformed-event',
			title: DROVR_IDEMPOTENCY_KEY_CONFLICT,
			detail: `the key holds another event (${DROVR_IDEMPOTENCY_KEY_CONFLICT})`,
			hint: DROVR_IDEMPOTENCY_KEY_CONFLICT,
		}
		expect(isIdempotencyKeyConflictProblem(servedText)).toBe(false)
		expect(drovrProblemCodes(null)).toEqual([])
		expect(drovrProblemCodes(42)).toEqual([])
	})

	it("retries a whole chunk when any stop in it is still owed, and counts a directory stop's cold-start as landed beside a refused fact", async () => {
		const fact: DrovrShadowEvent = {
			...ownerPurchase,
			type: 'contact.created',
			idempotencyKey: 'aihero:fact:1',
		}
		await expect(
			deliverBatchOrThrow({
				clampAt: Date.now(),
				events: [fact, ownerPurchase],
				config,
				fetcher: fetcherFor({ status: 429 }),
				warn: quiet,
			}),
		).rejects.toThrow('429')
		const answered = await deliverBatchOrThrow({
			clampAt: Date.now(),
			events: [directoryUnsubscribe, fact],
			config,
			fetcher: fetcherFor({ status: 409, problem: COLD_START }),
			warn: quiet,
		})
		expect(answered).toMatchObject({ accepted: 1, rejected: 1 })
		expect(answered.refused?.map(({ event }) => event.idempotencyKey)).toEqual([
			'aihero:fact:1',
		])
	})

	it('on a contact-sync batch, defers a fact drovr answered cold-start but refuses a stop off the directory (the hawk: held, never retried)', async () => {
		const fact: DrovrShadowEvent = {
			...ownerPurchase,
			type: 'contact.created',
			idempotencyKey: 'aihero:fact:1',
		}
		const answered = await deliverBatchOrThrow({
			clampAt: Date.now(),
			events: [fact, ownerPurchase, directoryUnsubscribe],
			config,
			fetcher: fetcherFor({ status: 409, problem: COLD_START }),
			warn: quiet,
			deferNotLive: true,
		})
		expect(answered).toMatchObject({ accepted: 1, rejected: 1 })
		expect(answered.deferred?.map(({ event }) => event.idempotencyKey)).toEqual(
			['aihero:fact:1'],
		)
		expect(answered.refused?.map(({ event }) => event.idempotencyKey)).toEqual([
			ownerPurchase.idempotencyKey,
		])
		expect(isHeldStopRefusal(answered.refused![0]!)).toBe(true)
	})

	// Opus (delta 519bde41) M1: 86 owner-copy unsubscribes on 09-27 came back
	// from the batch as exactly this item. A string, no type, no status.
	const PROD_NEVER_BORN_ITEM = (event: DrovrShadowEvent) => ({
		index: 0,
		status: 'rejected',
		detail: `{"code":"cold-start-never-born","error":"Contact ${event.contactId} has no actor on journey ${event.journeyId}, and ${event.type} does not start one; refusing the cold start"}`,
	})
	const prodItemFetcher = (event: DrovrShadowEvent) =>
		vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						accepted: 0,
						rejected: 1,
						failed: 0,
						results: [PROD_NEVER_BORN_ITEM(event)],
					}),
					{ status: 200 },
				),
		)

	it.each([ownerUnsubscribe, ownerPurchase])(
		"releases drovr's real never-born item (the 09-27 prod string) for an owner copy of $type, in bulk and on the straggler",
		async (event) => {
			const answered = await deliverBatchOrThrow({
				clampAt: Date.now(),
				events: [event],
				config,
				fetcher: prodItemFetcher(event),
				warn: quiet,
			})
			expect(answered.refused).toHaveLength(1)
			expect(isHeldStopRefusal(answered.refused![0]!)).toBe(false)
			const hold = vi.fn()
			const settle = vi.fn(async () => ({
				status: 'settled' as const,
				count: 1,
			}))
			await settleOrHoldStragglerStops(
				[event],
				await deliverBatchOrThrow({
					clampAt: Date.now(),
					events: [event],
					config,
					fetcher: prodItemFetcher(event),
					warn: quiet,
					deferNotLive: true,
				}),
				{ hold: hold as never, settle: settle as never },
			)
			expect(hold).not.toHaveBeenCalled()
			expect(settle).toHaveBeenCalledWith(
				[expect.objectContaining({ idempotencyKey: event.idempotencyKey })],
				DROVR_RELEASED_BY_STRAGGLER,
			)
		},
	)

	it("holds drovr's real never-born item for a directory stop: it is the suppression authority", async () => {
		const answered = await deliverBatchOrThrow({
			clampAt: Date.now(),
			events: [directoryUnsubscribe],
			config,
			fetcher: prodItemFetcher(directoryUnsubscribe),
			warn: quiet,
		})
		expect(isHeldStopRefusal(answered.refused![0]!)).toBe(true)
	})

	it("carries drovr's Retry-After on a stop's 429", async () => {
		const outcome = await deliverDrovrShadowEvent({
			clampAt: Date.now(),
			event: ownerPurchase,
			config,
			fetcher: vi.fn(
				async () =>
					new Response('{}', { status: 429, headers: { 'retry-after': '30' } }),
			),
		})
		expect(outcome).toMatchObject({
			status: 'failed',
			httpStatus: 429,
			retryAfterMs: 30_000,
		})
	})
})
