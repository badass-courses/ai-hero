import {
	retainAcceptedTeamInvoiceUntil,
	type AcceptedTeamInvoice,
} from './accepted-team-invoice'
import {
	CONFIRM_TTL_SECONDS,
	type PendingTeamInvoice,
	type TeamInvoiceDeps,
} from './create-team-invoice'

/** Separate in-memory order, verification, and recovery records for flow tests. */
export function teamInvoiceTestStorage(
	now: () => Date,
): Pick<TeamInvoiceDeps, 'pending' | 'accepted'> {
	const orders = new Map<string, AcceptedTeamInvoice>()
	const pending = new Map<
		string,
		{ expires: number; record: PendingTeamInvoice | string }
	>()
	const recovery = new Map<string, string>()
	const attempts = new Map<string, number>()
	const get = async (key: string) => {
		const order = orders.get(key)
		return order &&
			now().getTime() < retainAcceptedTeamInvoiceUntil(order.priceLock)
			? order
			: null
	}
	const put = (token: string, record: PendingTeamInvoice | string) =>
		void pending.set(token, {
			record,
			expires: now().getTime() + CONFIRM_TTL_SECONDS * 1000,
		})
	return {
		pending: {
			put: async (token, order) => put(token, structuredClone(order)),
			get: async (token) => {
				const entry = pending.get(token)
				if (!entry || now().getTime() >= entry.expires) return null
				return typeof entry.record === 'string'
					? get(entry.record)
					: entry.record
			},
		},
		accepted: {
			get,
			putIfAbsent: async (key, order) => {
				if (orders.has(key)) return false
				orders.set(key, structuredClone(order))
				return true
			},
			bind: async (token, key) => {
				recovery.set(token, key)
				put(token, key)
			},
			findForRecovery: async (token) => {
				const key = recovery.get(token)
				return key ? get(key) : null
			},
			firstAttempt: async (key, at) => {
				const prior = attempts.get(key)
				if (prior !== undefined) return prior
				const first = at.getTime()
				attempts.set(key, first)
				return first
			},
		},
	}
}
