import { createHash } from 'node:crypto'

import type { DrovrContactResolution } from './drovr-purchase-resolve'
import type { SweepPorts } from './purchase-address-sweep'

/** One hash: fact reference -> the drovr contacts it was delivered to. */
export const PURCHASE_ADDRESS_SWEEP_MARKS_KEY =
	'aih:purchase-address-sweep:delivered:v1'

/** Present while drovr asked us, or its failures tell us, to stay away. */
export const PURCHASE_ADDRESS_SWEEP_HOLD_KEY =
	'aih:purchase-address-sweep:hold:v1'

/** Facts whose post failed, scored by when they were last tried. */
export const PURCHASE_ADDRESS_SWEEP_RETRY_KEY =
	'aih:purchase-address-sweep:retry:v1'
/** Past the 90-day window, renewed by every failure. */
export const PURCHASE_ADDRESS_SWEEP_RETRY_TTL_SECONDS = 120 * 24 * 60 * 60

/**
 * One hash: purchase and address -> the drovr contact found there before AI
 * Hero wrote its own. Kept without expiry: a grant can end years later.
 */
export const ADDRESS_CONTACT_KEY = 'aih:purchase-address-contact:v1'

/** Upstash parses values as JSON, and an all-digit id would become a number. */
const MARK_PREFIX = 'contact:'

type HoldRedis = {
	exists(key: string): Promise<number>
	set(key: string, value: string, options: { px: number }): Promise<unknown>
}

export const createPurchaseAddressSweepHold = (redis: HoldRedis) => ({
	held: async () => (await redis.exists(PURCHASE_ADDRESS_SWEEP_HOLD_KEY)) > 0,
	hold: async (ms: number) => {
		await redis.set(PURCHASE_ADDRESS_SWEEP_HOLD_KEY, 'held', {
			px: Math.ceil(ms),
		})
	},
})

type RetryRedis = {
	zadd(key: string, entry: { score: number; member: string }): Promise<unknown>
	zrange(key: string, start: number, stop: number): Promise<unknown[]>
	zrem(key: string, member: string): Promise<unknown>
	zcard(key: string): Promise<number>
	expire(key: string, seconds: number): Promise<unknown>
}

export function createPurchaseAddressSweepRetries(
	redis: RetryRedis,
	now: () => number = Date.now,
): Pick<SweepPorts, 'readRetries' | 'addRetry' | 'dropRetry'> & {
	waiting(): Promise<number>
} {
	const key = PURCHASE_ADDRESS_SWEEP_RETRY_KEY
	const memberOf = (retry: { purchaseId: string; reference: string }) =>
		`${retry.purchaseId}|${retry.reference}`
	return {
		async readRetries(limit) {
			const members = await redis.zrange(key, 0, limit - 1)
			return members.flatMap((member) => {
				const at = typeof member === 'string' ? member.indexOf('|') : -1
				return typeof member === 'string' && at > 0
					? [
							{
								purchaseId: member.slice(0, at),
								reference: member.slice(at + 1),
							},
						]
					: []
			})
		},
		async addRetry(retry) {
			await redis.zadd(key, { score: now(), member: memberOf(retry) })
			await redis.expire(key, PURCHASE_ADDRESS_SWEEP_RETRY_TTL_SECONDS)
		},
		async dropRetry(retry) {
			await redis.zrem(key, memberOf(retry))
		},
		waiting: () => redis.zcard(key),
	}
}

/** The address itself never goes into a key. */
const addressHash = (email: string) =>
	createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex')

type AddressContactRedis = {
	hget(key: string, field: string): Promise<unknown>
	hset(key: string, values: Record<string, string>): Promise<unknown>
}

/**
 * Checkout and the included grant each ask drovr who is at an address, then
 * write locally, which can put a second contact there. Whichever runs second
 * hears `conflict`, so the first leaves its answer. Keyed by purchase and
 * address: it says nothing about another purchase or another holder.
 */
export function createAddressContacts(redis: AddressContactRedis) {
	const fieldOf = (purchaseId: string, email: string) =>
		`${purchaseId}:${addressHash(email)}`
	return {
		async remember(purchaseId: string, email: string, contactId: string) {
			await redis.hset(ADDRESS_CONTACT_KEY, {
				[fieldOf(purchaseId, email)]: `${MARK_PREFIX}${contactId}`,
			})
		},
		async recall(purchaseId: string, email: string) {
			const value = await redis.hget(
				ADDRESS_CONTACT_KEY,
				fieldOf(purchaseId, email),
			)
			return typeof value === 'string' && value.startsWith(MARK_PREFIX)
				? value.slice(MARK_PREFIX.length)
				: undefined
		},
	}
}

/**
 * Saves a clean answer and turns a `conflict` back into the saved one. Redis
 * failing changes nothing: the answer stands, and a conflict stays one.
 */
export async function settleAddressAnswer(
	purchaseId: string,
	email: string,
	answer: DrovrContactResolution,
	contacts?: Pick<
		ReturnType<typeof createAddressContacts>,
		'remember' | 'recall'
	>,
): Promise<DrovrContactResolution> {
	if (answer.status === 'missing') return answer
	try {
		const saved =
			contacts ??
			createAddressContacts((await import('@/server/redis-client')).redis)
		if (answer.status === 'resolved') {
			await saved.remember(purchaseId, email, answer.contactId)
			return answer
		}
		const contactId = await saved.recall(purchaseId, email)
		return contactId ? { status: 'resolved', contactId } : answer
	} catch {
		return answer
	}
}

type MarksRedis = {
	hmget(
		key: string,
		...fields: string[]
	): Promise<Record<string, unknown> | null>
	hset(key: string, values: Record<string, string>): Promise<unknown>
}

/**
 * Every contact a fact was delivered to, `contact:<id>,<id>`: an owner whose
 * address moved can have two, and a revoke must reach them all.
 */
export function createPurchaseAddressSweepMarks(
	redis: MarksRedis,
): Pick<SweepPorts, 'readDelivered' | 'markDelivered'> {
	const readDelivered = async (references: readonly string[]) => {
		const marks = new Map<string, ReadonlySet<string>>()
		if (references.length === 0) return marks
		const found = await redis.hmget(
			PURCHASE_ADDRESS_SWEEP_MARKS_KEY,
			...references,
		)
		for (const [reference, value] of Object.entries(found ?? {})) {
			if (typeof value === 'string' && value.startsWith(MARK_PREFIX))
				marks.set(
					reference,
					new Set(value.slice(MARK_PREFIX.length).split(',')),
				)
		}
		return marks
	}
	return {
		readDelivered,
		async markDelivered(reference, contactId) {
			const known = (await readDelivered([reference])).get(reference)
			if (known?.has(contactId)) return
			await redis.hset(PURCHASE_ADDRESS_SWEEP_MARKS_KEY, {
				[reference]: `${MARK_PREFIX}${[...(known ?? []), contactId].join(',')}`,
			})
		},
	}
}

/**
 * For the live paths, after drovr took a fact, so the sweep does not repeat
 * it. A lost mark costs one deduped repeat, so it never fails the caller.
 */
export async function markAddressDeliverySafely(
	reference: string,
	contactId: string,
): Promise<void> {
	try {
		const { redis } = await import('@/server/redis-client')
		await createPurchaseAddressSweepMarks(redis).markDelivered(
			reference,
			contactId,
		)
	} catch {
		// The sweep posts it once more and marks it then.
	}
}
