import { expect, it, vi } from 'vitest'
import { readDrovrListStateOutcome } from './drovr-list-state'
import { observeDrovrSignupConfirmations } from './drovr-signup-confirmation-metrics.server'

it.each([
	['no-consent-evidence', 'no-consent-evidence'],
	['no-contact', 'no-contact'],
	[null, 'unknown-state'],
] as const)(
	'counts a contract-shaped unknown 2xx (%s) as unavailable',
	async (unknownReason, reason) => {
		const id = 'synthetic-fixture'
		const row = {
			id: 'ce-fixture',
			contactId: id,
			requestedAt: new Date('2026-11-29T08:00:00Z'),
			contactExists: id,
			providerIdentityId: 'pi-fixture',
		}
		const chain = {
			from: () => chain,
			leftJoin: () => chain,
			where: () => chain,
			orderBy: () => chain,
			limit: async () => [row],
		}
		const insert = vi.fn()
		const onSubjectError = vi.fn()
		const body = {
			contactId: unknownReason === 'no-contact' ? null : id,
			evidence: null,
			forms: [],
			kitSubscriberId: null,
			scope: 'all',
			state: 'unknown',
			stops: [],
			tenantId: 'org-aihero',
			unknownReason,
		}
		const result = await observeDrovrSignupConfirmations({
			database: { select: () => chain, insert } as never,
			tier: 'recent',
			to: '2026-11-29T08:02:00Z',
			read: (contactId) =>
				readDrovrListStateOutcome(
					{ contactId },
					{
						baseUrl: 'https://drovr.example.test',
						apiKey: 'fixture',
						fetch: async () => Response.json(body),
					},
				),
			onSubjectError,
		})
		expect(result.counts).toMatchObject({
			read: 1,
			confirmed: 0,
			unavailable: 1,
		})
		expect(result.unavailableByReason).toEqual({ [reason]: 1 })
		expect(onSubjectError.mock.calls).toEqual([[{ contactId: id, reason }]])
		expect(insert).not.toHaveBeenCalled()
	},
)
