/** For both tries together, including the reading of the answer. */
const LONGEST_FETCH = 10_000

/**
 * Fetches something for a certificate. A new connection can give up while
 * another certificate keeps the process busy, so a failure gets a second try.
 */
export async function tryTwice<T>(get: (signal: AbortSignal) => Promise<T>) {
	const signal = AbortSignal.timeout(LONGEST_FETCH)
	return get(signal).catch((error) => {
		if (signal.aborted) throw error
		return get(signal)
	})
}
