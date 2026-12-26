import { isIP } from 'node:net'
import { requestIp } from '@/lib/learner-agent/rate-limit'

/** How many tries that don't work one network gets, and for how long they count. */
export const TRIES = 20
export const TRIES_WINDOW_MS = 10 * 60 * 1000
const REDIS_BUDGET_MS = 500

/** One person can hold a whole IPv6 /64, so count that as one address. */
export function network(address: string) {
	if (isIP(address) !== 6) return address
	const full = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(
		1,
		-1,
	)
	if (full.startsWith('::ffff:')) return full // an IPv4 address in IPv6 form
	const [head = '', tail] = full.split('::')
	const groups = head.split(':').filter(Boolean)
	if (tail !== undefined) {
		const last = tail.split(':').filter(Boolean)
		while (groups.length + last.length < 8) groups.push('0')
		groups.push(...last)
	}
	return groups.slice(0, 4).join(':')
}

/** The network a request came from, or null when its address isn't known. */
export function requestNetwork(request: Pick<Request, 'headers'>) {
	const address = requestIp(request)
	return isIP(address) ? network(address) : null
}

/** Counting tries may never hold a visitor up for longer than this. */
export async function withinBudget<T>(work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error('timeout')), REDIS_BUDGET_MS)
			}),
		])
	} finally {
		clearTimeout(timer)
	}
}

/** Why counting failed, in words that are safe to log. */
export const failureReason = (error: unknown) =>
	error instanceof Error && error.message === 'timeout'
		? 'timeout'
		: 'unavailable'
