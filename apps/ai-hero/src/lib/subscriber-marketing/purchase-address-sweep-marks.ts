import type { SweepPorts } from './purchase-address-sweep'

/** One hash: fact reference -> the contact at the address that got it. */
export const PURCHASE_ADDRESS_SWEEP_MARKS_KEY =
	'aih:purchase-address-sweep:delivered:v1'

/** Present while drovr asked us, or its failures tell us, to stay away. */
export const PURCHASE_ADDRESS_SWEEP_HOLD_KEY =
	'aih:purchase-address-sweep:hold:v1'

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
