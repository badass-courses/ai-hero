import type { SweepPorts } from './purchase-address-sweep'

/** One hash: fact reference -> the contact at the address that got it. */
export const PURCHASE_ADDRESS_SWEEP_MARKS_KEY =
	'aih:purchase-address-sweep:delivered:v1'

/** Upstash parses values as JSON, and an all-digit id would become a number. */
const MARK_PREFIX = 'contact:'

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
