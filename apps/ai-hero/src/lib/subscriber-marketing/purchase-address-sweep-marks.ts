import { createHash } from 'node:crypto'

import type { SweepPorts } from './purchase-address-sweep'

/** One hash: fact reference -> the contact at the address that got it. */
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

/** The drovr contact checkout found at the buyer's address, per purchase. */
export const CHECKOUT_ADDRESS_CONTACT_KEY = 'aih:checkout-address-contact:v1'
/** Fulfilment and its retries are long done by then. */
export const CHECKOUT_ADDRESS_CONTACT_TTL_MS = 7 * 24 * 60 * 60_000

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

type MemoRedis = {
	get(key: string): Promise<unknown>
	set(key: string, value: string, options: { px: number }): Promise<unknown>
}

/**
 * Checkout asks drovr who is at the buyer's address, then creates an AI Hero
 * contact there. A grant that asks after that hears `conflict`, so checkout
 * leaves it the answer. Keyed by purchase and address: it says nothing about
 * another purchase, or another holder of this one.
 */
export function createCheckoutAddressContacts(redis: MemoRedis) {
	const keyOf = (purchaseId: string, email: string) =>
		`${CHECKOUT_ADDRESS_CONTACT_KEY}:${purchaseId}:${addressHash(email)}`
	return {
		async remember(purchaseId: string, email: string, contactId: string) {
			await redis.set(keyOf(purchaseId, email), `${MARK_PREFIX}${contactId}`, {
				px: CHECKOUT_ADDRESS_CONTACT_TTL_MS,
			})
		},
		async recall(purchaseId: string, email: string) {
			const value = await redis.get(keyOf(purchaseId, email))
			return typeof value === 'string' && value.startsWith(MARK_PREFIX)
				? value.slice(MARK_PREFIX.length)
				: undefined
		},
	}
}

/** Losing it costs a grant that waits for drovr's reconciler. */
export async function rememberCheckoutContactSafely(
	purchaseId: string,
	email: string,
	contactId: string,
): Promise<void> {
	try {
		const { redis } = await import('@/server/redis-client')
		await createCheckoutAddressContacts(redis).remember(
			purchaseId,
			email,
			contactId,
		)
	} catch {
		// The grant then hears conflict and is counted, not posted.
	}
}

type MarksRedis = {
	hmget(
		key: string,
		...fields: string[]
	): Promise<Record<string, unknown> | null>
	hset(key: string, values: Record<string, string>): Promise<unknown>
}

export function createPurchaseAddressSweepMarks(
	redis: MarksRedis,
): Pick<SweepPorts, 'readDelivered' | 'markDelivered'> {
	return {
		async readDelivered(references) {
			const marks = new Map<string, string>()
			if (references.length === 0) return marks
			const found = await redis.hmget(
				PURCHASE_ADDRESS_SWEEP_MARKS_KEY,
				...references,
			)
			for (const [reference, value] of Object.entries(found ?? {})) {
				if (typeof value === 'string' && value.startsWith(MARK_PREFIX))
					marks.set(reference, value.slice(MARK_PREFIX.length))
			}
			return marks
		},
		async markDelivered(reference, contactId) {
			await redis.hset(PURCHASE_ADDRESS_SWEEP_MARKS_KEY, {
				[reference]: `${MARK_PREFIX}${contactId}`,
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
