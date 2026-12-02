import type { Redis } from '@upstash/redis'

import {
	readAcceptedTeamInvoice,
	readAcceptedTeamInvoiceReceipt,
	retainAcceptedTeamInvoiceUntil,
} from './accepted-team-invoice'
import {
	CONFIRM_TTL_SECONDS,
	teamInvoiceOrderKey,
	type PendingTeamInvoice,
	type TeamInvoiceDeps,
} from './create-team-invoice'
import type { TeamInvoiceResult } from './schema'

const RESULT_TTL_SECONDS = 2 * 24 * 60 * 60
const LOCK_TTL_SECONDS = 120

type TeamInvoiceRedis = Pick<Redis, 'get' | 'set' | 'del'>

const pendingKey = (token: string) => `team_invoice_pending:${token}`
const recoveryKey = (token: string) => `team_invoice_recovery:${token}`
const acceptedKey = (orderKey: string) => `${orderKey}:accepted`
export const acceptedFirstAttemptKey = (orderKey: string) => `${orderKey}:first-attempt`
const tokenPattern = /^[\w-]{32,64}$/
export const orderKeyPattern = /^team-invoice-[0-9a-f]{32}$/
const unixSeconds = (ms: number) => Math.floor(ms / 1000)

export async function readTeamInvoiceReceipt(redis: Pick<TeamInvoiceRedis, 'get'>, orderKey: string) {
	if (!orderKeyPattern.test(orderKey)) return null
	return readAcceptedTeamInvoiceReceipt(await redis.get<unknown>(acceptedKey(orderKey)))
}

const readAccepted = async (
	redis: Pick<TeamInvoiceRedis, 'get'>,
	orderKey: string,
) => {
	if (!orderKeyPattern.test(orderKey)) return null
	const order = readAcceptedTeamInvoice(
		await redis.get<unknown>(acceptedKey(orderKey)),
	)
	return order &&
		teamInvoiceOrderKey(order.request, new Date(order.startedAt)) === orderKey
		? order
		: null
}

/** Operational queue. SCAN + GET only; stale/deleted records are skipped. */
export async function* unconfirmedAcceptedTeamInvoices(
	redis: Pick<Redis, 'scan' | 'get'>,
) {
	let cursor = '0'
	const seen = new Set<string>()
	do {
		const [next, keys] = await redis.scan(cursor, {
			match: 'team-invoice-*:accepted',
			count: 100,
		})
		cursor = String(next)
		for (const key of keys) {
			if (typeof key !== 'string' || !key.endsWith(':accepted')) continue
			const orderKey = key.slice(0, -':accepted'.length)
			if (!orderKeyPattern.test(orderKey) || seen.has(orderKey)) continue
			seen.add(orderKey)
			const order = await readAccepted(redis, orderKey)
			if (!order) continue
			const result = await redis.get<TeamInvoiceResult>(`${orderKey}:result`)
			if (result?.kind !== 'sent') {
				const firstAttempt = await redis.get<number>(
					acceptedFirstAttemptKey(orderKey),
				)
				yield { orderKey, order, firstAttempt }
			}
		}
	} while (cursor !== '0')
}

export function teamInvoiceRedisStorage(
	redis: TeamInvoiceRedis,
	now: () => number = Date.now,
): Pick<TeamInvoiceDeps, 'pending' | 'accepted' | 'idempotency'> {
	const read = (orderKey: string) => readAccepted(redis, orderKey)
	return {
		pending: {
			put: async (token, order) => {
				await redis.set(pendingKey(token), order, { ex: CONFIRM_TTL_SECONDS })
			},
			get: async (token) => {
				if (!tokenPattern.test(token)) return null
				const pending = await redis.get<PendingTeamInvoice | string>(
					pendingKey(token),
				)
				return typeof pending === 'string' ? read(pending) : pending
			},
		},
		accepted: {
			get: read,
			putIfAbsent: async (orderKey, order) =>
				(await redis.set(acceptedKey(orderKey), order, {
					nx: true,
					exat: unixSeconds(retainAcceptedTeamInvoiceUntil(order.priceLock)),
				})) === 'OK',
			bind: async (token, orderKey, retainUntil) => {
				const acceptedExpiresAt = unixSeconds(retainUntil)
				await redis.set(recoveryKey(token), orderKey, {
					exat: acceptedExpiresAt,
				})
				await redis.set(pendingKey(token), orderKey, {
					exat: Math.min(
						Math.floor(now() / 1000) + CONFIRM_TTL_SECONDS,
						acceptedExpiresAt,
					),
				})
			},
			findForRecovery: async (token) => {
				if (!tokenPattern.test(token)) return null
				const orderKey = await redis.get<unknown>(recoveryKey(token))
				return typeof orderKey === 'string' ? read(orderKey) : null
			},
			attemptedAt: (orderKey) => redis.get<number>(acceptedFirstAttemptKey(orderKey)),
			finish: async (orderKey, receipt, retainUntil) => {
				// Replace the order, rather than writing a second result and later
				// deleting PII. The same key still prevents a same-day reaccept.
				await redis.set(acceptedKey(orderKey), receipt, { exat: unixSeconds(retainUntil) })
			},
			firstAttempt: async (orderKey, now, retainUntil) => {
				const key = acceptedFirstAttemptKey(orderKey)
				const at = now.getTime()
				const saved = await redis.set(key, at, {
					nx: true,
					exat: unixSeconds(retainUntil),
				})
				if (saved === 'OK') return at
				const prior = await redis.get<unknown>(key)
				if (typeof prior !== 'number' || !Number.isSafeInteger(prior)) {
					throw new Error('Cannot read first attempt for accepted invoice')
				}
				return prior
			},
		},
		idempotency: {
			get: async (orderKey) => {
				const result = await redis.get<TeamInvoiceResult>(`${orderKey}:result`)
				if (result) return result
				return await readTeamInvoiceReceipt(redis, orderKey) ? { kind: 'sent' } : null
			},
			lock: async (orderKey) =>
				(await redis.set(`${orderKey}:lock`, '1', {
					nx: true,
					ex: LOCK_TTL_SECONDS,
				})) === 'OK',
			unlock: async (orderKey) => {
				await redis.del(`${orderKey}:lock`)
			},
			set: async (orderKey, result, retainUntil) => {
				await redis.set(
					`${orderKey}:result`,
					result,
					retainUntil
						? { exat: Math.floor(retainUntil / 1000) }
						: { ex: RESULT_TTL_SECONDS },
				)
			},
		},
	}
}
