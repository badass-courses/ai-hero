import {
	retainAcceptedTeamInvoiceUntil,
	type AcceptedTeamInvoice,
	type AcceptedTeamInvoiceReceipt,
} from './accepted-team-invoice'
import {
	CONFIRM_TTL_SECONDS,
	type PendingTeamInvoice,
	type TeamInvoiceDeps,
} from './create-team-invoice'

/** Separate in-memory order, verification, and recovery records for flow tests. */
export function teamInvoiceTestStorage(
	now: () => Date,
) {
	const orders = new Map<string, AcceptedTeamInvoice>()
	const pending = new Map<
		string,
		{ expires: number; record: PendingTeamInvoice | string }
	>()
	const recovery = new Map<string, string>()
	const attempts = new Map<string, number>()
	const receipts = new Map<string, AcceptedTeamInvoiceReceipt>()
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
		receipt: (key: string) => receipts.get(key),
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
				if (orders.has(key) || receipts.has(key)) return false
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
			attemptedAt: async (key) => attempts.get(key) ?? null,
			finish: async (key, receipt) => {
				orders.delete(key)
				receipts.set(key, structuredClone(receipt))
			},
			firstAttempt: async (key, at) => {
				const prior = attempts.get(key)
				if (prior !== undefined) return prior
				const first = at.getTime()
				attempts.set(key, first)
				return first
			},
		},
	} satisfies Pick<TeamInvoiceDeps, 'pending' | 'accepted'> & {
		receipt: (key: string) => AcceptedTeamInvoiceReceipt | undefined
	}
}
