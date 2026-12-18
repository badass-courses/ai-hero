import { contactConsent, contactState } from '@/db/schema'
import { describe, expect, it } from 'vitest'

import {
	consentSchemaReady,
	findContactConsent,
	insertStateWithPurchaseConsentIfAbsent,
	readStateAndConsent,
} from './contact-consent-drizzle'
import type { ContactPurchaseConsent } from './contact-consent'
import type { ContactState } from './types'

const state = {
	id: 'state-1',
	contactId: 'c1',
	confidence: 1,
	updatedAt: '2026-12-03T20:30:00.000Z',
} as ContactState
const consent = {
	id: 'consent-1',
	contactId: 'c1',
	purchasedAt: '2026-11-04T10:00:00.000Z',
	recordedAt: '2026-12-03T20:30:00.000Z',
} as ContactPurchaseConsent

/** A fake db whose transaction commits only if the callback resolves. */
function fakeDb(fail?: { table: unknown; error: unknown }) {
	const committed: unknown[] = []
	return {
		committed,
		transaction: async (run: (tx: unknown) => Promise<void>) => {
			const pending: unknown[] = []
			await run({
				insert: (table: unknown) => ({
					values: async (values: unknown) => {
						if (fail && fail.table === table) throw fail.error
						pending.push({ table, values })
					},
				}),
			})
			committed.push(...pending)
		},
	}
}

const duplicate = Object.assign(new Error("Duplicate entry 'c1'"), {
	code: 'ER_DUP_ENTRY',
	errno: 1062,
})

describe('state and consent in one transaction', () => {
	it('inserts the state and its consent row together', async () => {
		const db = fakeDb()
		await expect(
			insertStateWithPurchaseConsentIfAbsent(db, state, consent),
		).resolves.toEqual({ inserted: true })
		expect(db.committed.map((row) => (row as { table: unknown }).table)).toEqual([
			contactState,
			contactConsent,
		])
	})

	it.each([
		['the state', contactState],
		['the consent row', contactConsent],
	])('commits nothing when %s already exists', async (_, table) => {
		const db = fakeDb({ table, error: duplicate })
		await expect(
			insertStateWithPurchaseConsentIfAbsent(db, state, consent),
		).resolves.toEqual({ inserted: false })
		expect(db.committed).toEqual([])
	})

	it('returns a structured refusal when the consent table is not deployed', async () => {
		const missing = Object.assign(new Error("Table 'AI_ContactConsent' doesn't exist"), {
			errno: 1146,
		})
		const db = fakeDb({ table: contactConsent, error: missing })
		await expect(
			insertStateWithPurchaseConsentIfAbsent(db, state, consent),
		).resolves.toEqual({ refusal: 'consent-schema-missing' })
		expect(db.committed).toEqual([])
		// Every read of the table answers the same refusal instead of throwing.
		const failingSelect = {
			select: () => {
				const chain: Record<string, unknown> = {}
				for (const step of ['from', 'leftJoin', 'where'])
					chain[step] = () => chain
				chain.limit = async () => {
					throw { cause: { errno: 1146 } }
				}
				return chain
			},
		}
		await expect(consentSchemaReady(failingSelect)).resolves.toEqual({
			refusal: 'consent-schema-missing',
		})
		await expect(findContactConsent(failingSelect, 'c1')).resolves.toEqual({
			refusal: 'consent-schema-missing',
		})
		await expect(readStateAndConsent(failingSelect, 'c1')).resolves.toEqual({
			refusal: 'consent-schema-missing',
		})
	})

	it('rethrows any other failure, committing nothing', async () => {
		const db = fakeDb({ table: contactConsent, error: new Error('lost connection') })
		await expect(
			insertStateWithPurchaseConsentIfAbsent(db, state, consent),
		).rejects.toThrow('lost connection')
		expect(db.committed).toEqual([])
	})
})
