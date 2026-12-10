import { setTimeout as sleep } from 'node:timers/promises'

import type { OwnershipReplayPorts } from '@/lib/subscriber-marketing/contact-ownership-replay'

const MAX_BATCH_SIZE = 50
const BATCH_PAUSE_MS = 10_000
const RETRIES = 6
const INITIAL_BACKOFF_MS = 30_000

export function parsePurchaseReplayArgs(args: string[]) {
	let apply = false
	let batchSize: number | undefined
	for (const arg of args) {
		if (arg === '--apply' && !apply) {
			apply = true
			continue
		}
		const size = /^--batch-size=([1-9]\d?)$/.exec(arg)?.[1]
		if (size && Number(size) <= MAX_BATCH_SIZE && batchSize === undefined) {
			batchSize = Number(size)
			continue
		}
		throw new Error('Expected --apply and/or --batch-size=1..50')
	}
	return { apply, batchSize: batchSize ?? MAX_BATCH_SIZE }
}

/** One sender for the whole apply. The script awaits each purchase in order. */
export function pacedPurchaseReplay(
	post: OwnershipReplayPorts['post'],
	batchSize: number,
	wait: (ms: number) => Promise<void> = sleep,
): OwnershipReplayPorts['post'] {
	let inBatch = 0
	return async (event) => {
		if (inBatch === batchSize) {
			await wait(BATCH_PAUSE_MS)
			inBatch = 0
		}
		inBatch++
		for (let attempt = 0; ; attempt++) {
			const result = await post(event)
			if (
				attempt === RETRIES ||
				result.status !== 'failed' ||
				(result.httpStatus !== 503 &&
					result.httpStatus !== 429 &&
					result.retryAfterMs === undefined)
			)
				return result
			const delay = Math.max(
				INITIAL_BACKOFF_MS * 2 ** attempt,
				result.retryAfterMs ?? 0,
			)
			// Node would turn a delay above the timer limit into a 1ms retry.
			if (delay > 2_147_483_647) return result
			await wait(delay)
		}
	}
}
