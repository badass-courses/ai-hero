import { createHash } from 'node:crypto'
import { contact, coupon, entitlements, sideEffectIntent } from '@/db/schema'
import { type SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '@/app/api/drovr/attempts/lookup/route'
import { maxDuration as executorMaxDuration } from '@/app/api/drovr/intents/route'
import { couponAttemptKeys } from './drovr-coupon-attempt-lookup'
import { issueIntentFor } from './drovr-evergreen-coupon'
import {
	acceptDrovrIntent,
	type DrovrExecutorRepository,
} from './drovr-executor'
import { mapDrovrShadowFact } from './drovr-shadow-emitter'
import {
	semanticCouponId,
	entitlementId,
} from './evergreen-offer-journey/coupon-authority'
import {
	EVERGREEN_OFFER_AMOUNT_OFF_CENTS,
	EVERGREEN_OFFER_MAX_USES,
	EVERGREEN_OFFER_PRODUCT_ID,
} from './evergreen-offer-journey/domain'
import type { SideEffectIntent } from './types'

const { transaction, forbiddenWrite, env } = vi.hoisted(() => ({
	transaction: vi.fn(),
	forbiddenWrite: vi.fn(() => {
		throw new Error('lookup must not write')
	}),
	env: {
		DROVR_EXECUTOR_TOKEN: 'synthetic-executor-token' as string | undefined,
	},
}))
vi.mock('@/db', () => ({
	db: {
		transaction,
		insert: forbiddenWrite,
		update: forbiddenWrite,
		delete: forbiddenWrite,
	},
}))
vi.mock('@/env.mjs', () => ({ env }))

const request = {
	tenantId: 'org-aihero',
	journeyId: 'crash-course-evergreen-offer',
	kind: 'coupon.issue',
	contactId: 'fixture-contact-ä',
	intentKey: 'fixture-attempt-α',
}
const { tenantId, journeyId, kind, contactId, intentKey } = request
const { ownershipKey, couponId, creditId } = couponAttemptKeys(contactId)
const readAt = '2026-01-14T09:10:11.123Z'
const completedAt = '2026-01-14T09:00:00.000Z'
const expiresAt = '2026-01-15T09:00:00.000Z'
const payload = {
	productId: EVERGREEN_OFFER_PRODUCT_ID,
	amountOffCents: EVERGREEN_OFFER_AMOUNT_OFF_CENTS,
	maxUses: EVERGREEN_OFFER_MAX_USES,
	exclusive: true as const,
	regularPriceCents: EVERGREEN_OFFER_AMOUNT_OFF_CENTS + 500,
	effectivePriceCents: 500,
	issueAt: completedAt,
	expiresAt,
	timezone: 'UTC',
	timezoneSource: 'fallback',
}
const executorIntent = {
	tenantId,
	journeyId,
	kind,
	contactId,
	idempotencyKey: intentKey,
	dueAt: completedAt,
	payload,
}
const intentRow = (
	overrides: Partial<SideEffectIntent> = {},
): SideEffectIntent => ({
	id: 'fixture-side-effect-row',
	nextActionId: 'fixture-next-action',
	contactId,
	provider: 'kit',
	type: 'issue-evergreen-coupon',
	status: 'pending',
	idempotencyKey: ownershipKey,
	gates: [],
	reviewReasons: [],
	metadata: { drovr: { tenantId, journeyId, intentKey } },
	createdAt: completedAt,
	...overrides,
})
const sha16 = (value: string) =>
	createHash('sha256').update(value).digest('hex').slice(0, 16)
const dialect = new MySqlDialect()
const tables = [sideEffectIntent, coupon, entitlements, contact] as const
const expectedKeys = new Map<unknown, string>([
	[sideEffectIntent, ownershipKey],
	[coupon, couponId],
	[entitlements, creditId],
	[contact, contactId],
])

let rows: Map<unknown, unknown[]>
let trace: unknown[]
let isolationLevel: string
let failOn: unknown
let afterRead: ((table: unknown) => void) | undefined

beforeEach(() => {
	rows = new Map()
	trace = []
	failOn = undefined
	afterRead = undefined
	isolationLevel = 'REPEATABLE-READ'
	forbiddenWrite.mockClear()
	transaction.mockReset().mockImplementation(async (run, options) => {
		expect(options).toBeUndefined()
		const snapshot = new Map(rows)
		return run({
			execute: async (query: SQL) => {
				trace.push('clock')
				expect(dialect.sqlToQuery(query).sql).toContain('UTC_TIMESTAMP(3)')
				return { rows: [{ readAt, isolationLevel }] }
			},
			select: () => ({
				from: (table: unknown) => ({
					where: (filter: SQL) => ({
						limit: async (limit: number) => {
							trace.push(table)
							expect(limit).toBe(1)
							expect(dialect.sqlToQuery(filter).params).toEqual([
								expectedKeys.get(table),
							])
							if (table === failOn)
								throw new Error(
									`mock driver error with ${contactId} ${intentKey}`,
								)
							afterRead?.(table)
							return snapshot.get(table) ?? []
						},
					}),
				}),
			}),
			insert: forbiddenWrite,
			update: forbiddenWrite,
			delete: forbiddenWrite,
		})
	})
})

const post = async (
	body: unknown = request,
	bearer = env.DROVR_EXECUTOR_TOKEN,
) => {
	const res = await POST(
		new Request('https://example.test/api/drovr/attempts/lookup', {
			method: 'POST',
			body: typeof body === 'string' ? body : JSON.stringify(body),
			headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
		}),
	)
	expect(res.headers.get('Cache-Control')).toBe('no-store')
	expect(forbiddenWrite).not.toHaveBeenCalled()
	return { status: res.status, body: await res.json() }
}

const executorRepository = (
	row: SideEffectIntent,
): DrovrExecutorRepository => ({
	findContactById: async () => ({
		id: contactId,
		email: 'fixture@example.test',
		isProvisional: false,
		lifecycle: 'new',
		createdAt: completedAt,
		updatedAt: completedAt,
	}),
	findSideEffectIntentByIdempotencyKey: async (key) =>
		key === row.idempotencyKey ? row : undefined,
	findValuePathEmailSideEffectIntentsByContact: async () => [],
	createSideEffectIntent: forbiddenWrite,
})

describe('POST /api/drovr/attempts/lookup', () => {
	it('authenticates before doing any reads', async () => {
		expect((await post(request, 'wrong')).status).toBe(401)
		expect((await post(request, '')).status).toBe(401)
		expect(transaction).not.toHaveBeenCalled()
	})

	it.each([
		'{',
		{ ...request, tenantId: 'org-fixture' },
		{ ...request, journeyId: 'fixture-journey' },
		{ ...request, kind: 'email.send' },
		{ ...request, contactId: ' ' },
		{ ...request, contactId: 'x'.repeat(256) },
		{ ...request, intentKey: '' },
		{ ...request, intentKey: 'x'.repeat(501) },
		{ ...request, intentKey: 1 },
	])('rejects invalid JSON or request %j without any reads', async (body) => {
		expect((await post(body)).status).toBe(400)
		expect(transaction).not.toHaveBeenCalled()
	})

	it('returns exact absence evidence stamped by the database in one transaction', async () => {
		expect(await post()).toEqual({
			status: 200,
			body: {
				tenantId,
				journeyId,
				kind,
				routeVersion: 1,
				contactSha16: sha16(contactId),
				intentKeySha16: sha16(intentKey),
				verdict: 'absent',
				readAt,
				consistency: 'primary',
				maxRequestMs: executorMaxDuration * 1000,
				checked: { ownershipKey: true, semanticCoupon: true, credit: true },
				contact: false,
			},
		})
		expect(transaction).toHaveBeenCalledOnce()
		expect(trace).toEqual(['clock', ...tables])
	})

	it('is absent before a late acceptance and pending in the next snapshot', async () => {
		rows.set(contact, [{ id: contactId }])
		afterRead = (table) => {
			if (table === sideEffectIntent) rows.set(sideEffectIntent, [intentRow()])
		}
		expect((await post()).body).toMatchObject({
			verdict: 'absent',
			contact: true,
		})
		expect((await post()).body).toMatchObject({ verdict: 'pending' })
	})

	it('keeps sending pending when the coupon is already minted but completion has not landed', async () => {
		rows.set(sideEffectIntent, [intentRow({ status: 'sending' })])
		rows.set(coupon, [{ id: couponId }])
		expect((await post()).body).toMatchObject({ verdict: 'pending' })
	})

	it('reports the existing owner hash when a different intent holds the contact slot', async () => {
		const held = 'fixture-other-attempt'
		rows.set(sideEffectIntent, [
			intentRow({
				metadata: { drovr: { tenantId, journeyId, intentKey: held } },
			}),
		])
		const { body } = await post()
		expect(body).toMatchObject({
			verdict: 'other-intent',
			status: 'pending',
			heldIntentKeySha16: sha16(held),
			intentKeySha16: sha16(intentKey),
		})
		expect(JSON.stringify(body)).not.toContain(held)
	})

	it.each([
		['provider refusal for fixture@example.test', 'blocked-other'],
		['evergreen-held-for-exit: fixture detail', 'evergreen-held-for-exit'],
		['synthetic-principal', 'synthetic-principal'],
		['evergreen-offer-fields-not-in-kit', 'evergreen-offer-fields-not-in-kit'],
		['shadow-newsletter-owner-missing', 'shadow-newsletter-owner-missing'],
	])(
		'maps the last block reason %s to %s without forwarding raw reasons',
		async (reason, reasonClass) => {
			rows.set(sideEffectIntent, [
				intentRow({
					status: 'blocked',
					reviewReasons: ['synthetic-principal', reason],
				}),
			])
			const { body } = await post()
			expect(body).toMatchObject({ verdict: 'blocked', reasonClass })
			expect(body).not.toHaveProperty('reviewReasons')
			if (reason !== reasonClass)
				expect(JSON.stringify(body)).not.toContain(reason)
		},
	)

	it('uses the same keys as the writer and the exact existing-row executor completion', async () => {
		const authorityKey = issueIntentFor(contactId, payload).idempotencyKey
		expect(couponId).toBe(semanticCouponId(authorityKey))
		expect(creditId).toBe(entitlementId(couponId))
		const row = intentRow()
		const createSideEffectIntent = vi.fn(
			async (input: SideEffectIntent) => input,
		)
		const executor = (repository: DrovrExecutorRepository) =>
			acceptDrovrIntent({
				repository,
				intent: executorIntent,
				now: readAt,
				evergreen: { enabled: true },
			})
		const accepted = await executor({
			...executorRepository(row),
			findSideEffectIntentByIdempotencyKey: async () => undefined,
			createSideEffectIntent,
		})
		expect(accepted).toMatchObject({
			status: 'accepted',
			idempotencyKey: ownershipKey,
			created: true,
		})
		expect(createSideEffectIntent).toHaveBeenCalledWith(
			expect.objectContaining({ idempotencyKey: ownershipKey }),
		)

		const completed = {
			...row,
			status: 'completed' as const,
			completedAt,
			metadata: { ...row.metadata, couponId, expiresAt },
		}
		rows.set(sideEffectIntent, [completed])
		rows.set(coupon, [{ id: couponId }])
		const result = await executor(executorRepository(completed))
		if (result.status !== 'completed') throw new Error('fixture must complete')
		const { body } = await post()
		expect(body.verdict).toBe('completed')
		expect(body.completion).toEqual(result.completion)
		expect(body).not.toHaveProperty('contactId')
		expect(body).not.toHaveProperty('intentKey')
	})

	it.each([
		['coupon-EffectPermanentRefusal', 'coupon-effectpermanentrefusal'],
		['coupon-offer-payload-invalid', 'coupon-offer-payload-invalid'],
		['coupon-intent-invalid', 'coupon-intent-invalid'],
		['coupon-EffectTransientUnavailable', 'coupon-effecttransientunavailable'],
	])(
		'returns the safe failure class and coupon.failed event for %s',
		async (reason, reasonClass) => {
			const base = intentRow({
				status: 'failed',
				reviewReasons: [reason],
			})
			const row = {
				...base,
				metadata: { ...base.metadata, failedAt: completedAt },
			}
			rows.set(sideEffectIntent, [row])
			const [completion] = mapDrovrShadowFact({
				kind: 'side-effect-intent-failed',
				intent: row,
			})
			expect(completion?.type).toBe('coupon.failed')
			expect((await post()).body).toMatchObject({
				verdict: 'failed',
				reasonClass,
				completion,
			})
			rows.set(sideEffectIntent, [base])
			expect((await post()).body).not.toHaveProperty('completion')
		},
	)

	it.each([
		'coupon-EffectAmbiguous',
		'provider refusal for fixture@example.test',
		'kit-500',
	])(
		'does not offer completion proof for a failed row with reason %s',
		async (reason) => {
			const row = intentRow({ status: 'failed', reviewReasons: [reason] })
			rows.set(sideEffectIntent, [
				{ ...row, metadata: { ...row.metadata, failedAt: completedAt } },
			])
			const { body } = await post()
			expect(body).toMatchObject({
				verdict: 'unknown',
				reason: 'failure-not-terminal',
			})
			expect(body).not.toHaveProperty('completion')
			expect(body).not.toHaveProperty('reviewReasons')
			expect(JSON.stringify(body)).not.toContain(reason)
		},
	)

	it('keeps a failed row with a coupon unknown even for an allowlisted failure', async () => {
		rows.set(sideEffectIntent, [
			intentRow({ status: 'failed', reviewReasons: ['coupon-intent-invalid'] }),
		])
		rows.set(coupon, [{ id: couponId }])
		const { body } = await post()
		expect(body).toMatchObject({
			verdict: 'unknown',
			reason: 'failed-with-coupon',
		})
		expect(body).not.toHaveProperty('completion')
	})

	it.each([
		['coupon', coupon, couponId],
		['credit', entitlements, creditId],
	] as const)(
		'returns unknown for %s without a request',
		async (_label, table, id) => {
			rows.set(table, [{ id }])
			expect(await post()).toMatchObject({
				status: 200,
				body: { verdict: 'unknown', reason: 'commerce-without-request' },
			})
		},
	)

	it('returns unknown for completed without its semantic coupon, or invalid completion metadata', async () => {
		rows.set(sideEffectIntent, [intentRow({ status: 'completed' })])
		expect((await post()).body).toMatchObject({
			verdict: 'unknown',
			reason: 'completed-without-coupon',
		})
		rows.set(coupon, [{ id: couponId }])
		expect((await post()).body).toMatchObject({
			verdict: 'unknown',
			reason: 'completion-evidence-invalid',
		})
		const row = intentRow({ status: 'completed' })
		rows.set(sideEffectIntent, [
			{ ...row, metadata: { ...row.metadata, couponId, expiresAt } },
		])
		expect((await post()).body).toMatchObject({
			verdict: 'unknown',
			reason: 'completion-evidence-invalid',
		})
	})

	it.each([
		{ contactId: 'fixture-other-contact' },
		{ type: 'send-evergreen-email' },
		{ provider: 'postmark' },
	] satisfies Partial<SideEffectIntent>[])(
		'fails closed for a mismatched ownership row %j',
		async (override) => {
			rows.set(sideEffectIntent, [intentRow(override)])
			expect((await post()).body).toMatchObject({
				verdict: 'unknown',
				reason: 'request-row-mismatch',
			})
		},
	)

	it('does not treat a partial read as absence or expose a driver error', async () => {
		failOn = entitlements
		const result = await post()
		expect(result).toMatchObject({
			status: 503,
			body: {
				verdict: 'unknown',
				reason: 'primary-read-failed',
				contactSha16: sha16(contactId),
				intentKeySha16: sha16(intentKey),
			},
		})
		expect(JSON.stringify(result)).not.toContain(contactId)
		expect(JSON.stringify(result)).not.toContain(intentKey)
	})

	it('refuses to certify absence without repeatable reads', async () => {
		isolationLevel = 'READ-COMMITTED'
		expect(await post()).toMatchObject({
			status: 503,
			body: { verdict: 'unknown' },
		})
		expect(trace).toEqual(['clock'])
	})
})
