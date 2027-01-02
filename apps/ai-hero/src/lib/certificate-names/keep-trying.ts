/** For all tries together, including the reading of the answer. */
const LONGEST_FETCH = 10_000
const FIRST_PAUSE = 100
const LONGEST_PAUSE = 1000

/** An answer that stays the same however often we ask. */
export class FinalError extends Error {}

/** What to throw for an answer with this status. */
export const failedWith = (status: number, message: string) =>
	status === 429 || status >= 500 ? new Error(message) : new FinalError(message)

/**
 * Fetches something for a certificate. Drawing keeps the process busy, and a
 * new connection gives up in that time. So try again after a pause, in which
 * the drawing can finish, until the time is over.
 */
export async function keepTrying<T>(
	get: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const signal = AbortSignal.timeout(LONGEST_FETCH)
	for (let pause = FIRST_PAUSE; ; pause = Math.min(pause * 2, LONGEST_PAUSE)) {
		try {
			return await get(signal)
		} catch (error) {
			if (error instanceof FinalError || signal.aborted) throw error
			await new Promise((resolve) => setTimeout(resolve, pause))
			if (signal.aborted) throw error
		}
	}
}
