import { PURCHASE_STATUS_UPDATED_EVENT } from '@coursebuilder/core/events/commerce'
import type { SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type CohortCountSelection = { count: SQL; productStillCounted?: SQL }

const f = vi.hoisted(() => ({
	findEntitlements: vi.fn(),
	countCohortPurchases: vi.fn(),
	updateEntitlements: vi.fn(),
	removeRole: vi.fn<
		[],
		Promise<{ status: 'success' } | { status: 'error'; reason: string }>
	>(async () => ({ status: 'success' })),
}))

vi.mock('@/db', () => ({
	db: {
		query: {
			entitlementTypes: {
				findFirst: async ({ where }: { where: SQL }) => ({
					id:
						dialect.sqlToQuery(where).params[0] === 'cohort_discord_role'
							? cohortRoleType
							: workshopRoleType,
				}),
				findMany: async () => [
					{ id: cohortRoleType },
					{ id: workshopRoleType },
				],
			},
			entitlements: { findMany: f.findEntitlements },
		},
		select: (fields: CohortCountSelection) => ({
			from: () => ({
				innerJoin: () => ({
					where: (where: SQL) => f.countCohortPurchases(where, fields),
				}),
			}),
		}),
		update: () => ({ set: f.updateEntitlements }),
	},
}))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: vi.fn((config, _triggers, handler) => ({
			config,
			handler,
		})),
	},
}))
vi.mock('@/lib/discord-query', () => ({ getDiscordAccount: vi.fn() }))
vi.mock('@/lib/discord-utils', () => ({ removeDiscordRole: f.removeRole }))
vi.mock('@/lib/entitlements', () => ({
	EntitlementSourceType: { PURCHASE: 'PURCHASE' },
}))
vi.mock('@/server/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }))

import { DISCORD_LEGEND_ROLE_ID } from '@/lib/discord-legend'

import { removePurchaseRoleDiscord } from './remove-purchase-role-discord'

const dialect = new MySqlDialect()
const cohortRoleType = 'type-id-cohort'
const workshopRoleType = 'type-id-workshop'
const productId = 'product-test'
const purchaseId = 'purchase-test'
const userId = 'user-test'
const roleId = 'cohort-role-test'
const originalDeletedAt = new Date('2026-11-27T17:02:06Z')

type TestEntitlement = {
	id: string
	userId: string
	sourceId: string
	sourceType: string
	entitlementType: string
	metadata: {
		discordRoleId: string
		legendHold?: { kind: 'grandfathered'; ruling: string }
	}
	deletedAt: Date | null
	expiresAt?: Date
}

function entitlement(
	overrides: Partial<TestEntitlement> = {},
): TestEntitlement {
	return {
		id: 'entitlement-test',
		userId,
		sourceId: purchaseId,
		sourceType: 'PURCHASE',
		entitlementType: cohortRoleType,
		metadata: { discordRoleId: roleId },
		deletedAt: null,
		...overrides,
	}
}

let rows: ReturnType<typeof entitlement>[]

function run({
	status = 'Refunded',
	productType = 'cohort',
	persistedStatus = status,
	lostProductId = productId,
	memo = new Map<string, unknown>(),
}: {
	status?: string
	productType?: string
	persistedStatus?: string
	lostProductId?: string
	memo?: Map<string, unknown>
} = {}) {
	const removalSteps = new Set<string>()
	const input = {
		event: {
			name: PURCHASE_STATUS_UPDATED_EVENT,
			data: { stripeChargeId: 'charge-test', status },
		},
		step: {
			run: async (name: string, fn: () => unknown) => {
				if (name.startsWith('remove discord role ')) {
					if (removalSteps.has(name))
						throw new Error(`Duplicate Discord step: ${name}`)
					removalSteps.add(name)
				}
				if (memo.has(name)) return memo.get(name)
				const result = await fn()
				memo.set(name, result)
				return result
			},
		},
		db: {
			getPurchaseForStripeCharge: async () => ({
				id: purchaseId,
				userId,
				productId: lostProductId,
				status: persistedStatus,
			}),
			getUserById: async () => ({ id: userId }),
			getProduct: async () => ({ id: lostProductId, type: productType }),
		},
	}
	// The Inngest mock exposes the handler so tests can run its steps inline.
	const workflow = removePurchaseRoleDiscord as unknown as {
		config: unknown
		handler: (args: typeof input) => Promise<unknown>
	}
	return workflow.handler(input)
}

beforeEach(() => {
	vi.clearAllMocks()
	rows = []
	f.findEntitlements.mockImplementation(async ({ where }: { where: SQL }) => {
		const { sql, params } = dialect.sqlToQuery(where)
		return rows
			.filter((row) => {
				if (!params.includes(row.userId)) return false
				if (sql.includes('`deletedAt` is null') && row.deletedAt) return false
				if (
					sql.includes('`expiresAt` > CURRENT_TIMESTAMP') &&
					row.expiresAt &&
					row.expiresAt <= new Date()
				)
					return false
				if (sql.includes('`sourceType` =') && !params.includes(row.sourceType))
					return false
				if (sql.includes('`sourceId` =') && !params.includes(row.sourceId))
					return false
				if (
					sql.includes('`entitlementType` in') &&
					!params.includes(row.entitlementType)
				)
					return false
				if (
					sql.includes('`entitlementType` =') &&
					!params.includes(row.entitlementType)
				)
					return false
				if (
					sql.includes('JSON_EXTRACT') &&
					!params.includes(row.metadata.discordRoleId)
				)
					return false
				return true
			})
			.map((row) => ({ ...row }))
	})
	f.updateEntitlements.mockImplementation(
		({ deletedAt }: { deletedAt: Date }) => ({
			where: async (where: SQL) => {
				const { sql, params } = dialect.sqlToQuery(where)
				for (const row of rows) {
					if (
						params.includes(row.id) &&
						!(sql.includes('`deletedAt` is null') && row.deletedAt)
					) {
						row.deletedAt = deletedAt
					}
				}
			},
		}),
	)
})

describe('remove-purchase-role-discord', () => {
	it('serializes runs so concurrent refunds see each other soft-deletes', () => {
		expect(removePurchaseRoleDiscord).toHaveProperty(
			'config.concurrency.limit',
			1,
		)
	})

	it.each(['Refunded', 'Banned'])(
		'removes a %s purchase role even after its entitlement was deleted',
		async (status) => {
			rows.push(entitlement({ deletedAt: originalDeletedAt }))

			expect(await run({ status })).toMatchObject({
				status: 'success',
				rolesRemoved: 1,
			})
			expect(f.removeRole.mock.calls).toEqual([[userId, roleId]])
			expect(rows[0]?.deletedAt).toBe(originalDeletedAt)
		},
	)

	it('removes and soft-deletes an entitlement that has not been deleted yet', async () => {
		rows.push(entitlement())

		expect(await run()).toMatchObject({ status: 'success', rolesRemoved: 1 })
		expect(f.removeRole.mock.calls).toEqual([[userId, roleId]])
		expect(rows[0]?.deletedAt).toBeInstanceOf(Date)
	})

	it('removes a shared role once but retires both purchase grant rows', async () => {
		rows.push(
			entitlement(),
			entitlement({ id: 'duplicate', entitlementType: workshopRoleType }),
		)
		expect(await run()).toMatchObject({ rolesRemoved: 1 })
		expect(f.removeRole.mock.calls).toEqual([[userId, roleId]])
		expect(rows.map((row) => row.deletedAt)).toEqual([
			expect.any(Date),
			expect.any(Date),
		])
	})

	it('attempts every role before retrying and does not retire failed grants early', async () => {
		const first = entitlement()
		const duplicate = entitlement({ id: 'duplicate' })
		const other = entitlement({
			id: 'other',
			metadata: { discordRoleId: 'other-role' },
		})
		rows.push(first, duplicate, other)
		f.removeRole.mockResolvedValueOnce({
			status: 'error',
			reason: 'rate limited',
		})
		const memo = new Map<string, unknown>()

		await expect(run({ memo })).rejects.toBeInstanceOf(AggregateError)
		expect(f.removeRole.mock.calls).toEqual([
			[userId, roleId],
			[userId, 'other-role'],
		])
		expect(first.deletedAt).toBeNull()
		expect(duplicate.deletedAt).toBeNull()
		expect(other.deletedAt).toBeInstanceOf(Date)

		await expect(run({ memo })).resolves.toMatchObject({ rolesRemoved: 2 })
		expect(f.removeRole.mock.calls).toEqual([
			[userId, roleId],
			[userId, 'other-role'],
			[userId, roleId],
			[userId, 'other-role'],
		])
		expect(first.deletedAt).toBeInstanceOf(Date)
		expect(duplicate.deletedAt).toBeInstanceOf(Date)
	})

	it('preserves a new live grant that arrived between a Discord failure and retry', async () => {
		const refunded = entitlement()
		rows.push(refunded)
		f.removeRole.mockResolvedValueOnce({
			status: 'error',
			reason: 'rate limited',
		})
		const memo = new Map<string, unknown>()
		await expect(run({ memo })).rejects.toBeInstanceOf(AggregateError)

		const newGrant = entitlement({
			id: 'new-grant',
			sourceId: 'other-purchase',
		})
		rows.push(newGrant)
		await expect(run({ memo })).resolves.toMatchObject({ rolesRemoved: 0 })
		expect(f.removeRole.mock.calls).toEqual([[userId, roleId]])
		expect(refunded.deletedAt).toBeInstanceOf(Date)
		expect(newGrant.deletedAt).toBeNull()
	})

	it('ignores an expired MANUAL grant when deciding whether to keep a role', async () => {
		const expired = entitlement({
			id: 'expired',
			sourceType: 'MANUAL',
			sourceId: 'manual',
			expiresAt: new Date(0),
		})
		rows.push(entitlement(), expired)
		expect(await run()).toMatchObject({ rolesRemoved: 1 })
		expect(f.removeRole.mock.calls).toEqual([[userId, roleId]])
		expect(expired.deletedAt).toBeNull()
	})

	it('keeps the timestamp if cleanup soft-deletes the row during Discord removal', async () => {
		const row = entitlement()
		rows.push(row)
		f.removeRole.mockImplementationOnce(async () => {
			row.deletedAt = originalDeletedAt
			return { status: 'success' }
		})

		await run()

		expect(row.deletedAt).toBe(originalDeletedAt)
	})

	it.each(['PURCHASE', 'MANUAL'])(
		'keeps a role still granted by a live %s entitlement',
		async (sourceType) => {
			rows.push(
				entitlement({ deletedAt: originalDeletedAt }),
				entitlement({
					id: 'other-entitlement',
					sourceId: 'other-source',
					sourceType,
					entitlementType: workshopRoleType,
				}),
			)

			expect(await run()).toMatchObject({ status: 'success', rolesRemoved: 0 })
			expect(f.removeRole).not.toHaveBeenCalled()
			expect(rows[0]?.deletedAt).toBe(originalDeletedAt)
			expect(rows[1]?.deletedAt).toBeNull()
		},
	)
})

function legend(overrides: Partial<TestEntitlement> = {}) {
	return entitlement({
		id: 'legend-test',
		sourceType: 'MANUAL',
		sourceId: 'legend-grant',
		metadata: { discordRoleId: DISCORD_LEGEND_ROLE_ID },
		...overrides,
	})
}

function cohortPurchases(...purchases: [productId: string, status: string][]) {
	f.countCohortPurchases.mockImplementation(
		async (where: SQL, fields: CohortCountSelection) => {
			const { params } = dialect.sqlToQuery(where)
			expect(params).toEqual([userId, 'Valid', 'Restricted', 'cohort'])
			expect(dialect.sqlToQuery(fields.count).sql).toContain('count(distinct ')
			const active = new Set(
				purchases
					.filter(([, status]) => params.includes(status))
					.map(([id]) => id),
			)
			// Project the old before-count column only when running against the review base.
			const oldProduct =
				fields.productStillCounted &&
				dialect.sqlToQuery(fields.productStillCounted).params[0]
			return [
				{
					count: active.size,
					productStillCounted:
						typeof oldProduct === 'string' && active.has(oldProduct) ? 1 : 0,
				},
			]
		},
	)
}

describe('Legend after a purchase status change', () => {
	it.each(['Refunded', 'Banned'])(
		'revokes Legend when a %s cohort purchase drops the count from 3 to 2',
		async (status) => {
			const manual = legend()
			const anotherManual = legend({
				id: 'other-legend',
				sourceId: 'manual-award',
			})
			rows.push(manual, anotherManual)
			cohortPurchases(
				['cohort-a', 'Valid'],
				['cohort-b', 'Restricted'],
				[productId, status],
			)

			expect(await run({ status })).toMatchObject({
				status: 'success',
				rolesRemoved: 1,
			})
			expect(f.removeRole.mock.calls).toEqual([
				[userId, DISCORD_LEGEND_ROLE_ID],
			])
			expect(manual.deletedAt).toBeInstanceOf(Date)
			expect(anotherManual.deletedAt).toBeInstanceOf(Date)
		},
	)

	it.each([productId, 'second-loss'])(
		'revokes once when both cohort losses are already persisted and %s runs first',
		async (first) => {
			const row = legend()
			rows.push(row)
			cohortPurchases(
				['remaining', 'Valid'],
				[productId, 'Refunded'],
				['second-loss', 'Refunded'],
			)

			await run({ lostProductId: first })
			await run({
				lostProductId: first === productId ? 'second-loss' : productId,
			})

			expect(f.removeRole.mock.calls).toEqual([
				[userId, DISCORD_LEGEND_ROLE_ID],
			])
			expect(row.deletedAt).toBeInstanceOf(Date)
		},
	)

	it('keeps grandfathered Legend at two cohorts on a replayed refund', async () => {
		const row = legend({
			metadata: {
				discordRoleId: DISCORD_LEGEND_ROLE_ID,
				legendHold: { kind: 'grandfathered', ruling: 'test-grandfather' },
			},
		})
		rows.push(row)
		cohortPurchases(
			['cohort-a', 'Valid'],
			['cohort-b', 'Valid'],
			[productId, 'Refunded'],
		)

		await run()
		await run()

		expect(f.removeRole).not.toHaveBeenCalled()
		expect(row.deletedAt).toBeNull()
	})

	it('revokes an unheld Legend at two distinct cohorts even when both purchases of one cohort remain', async () => {
		const row = legend()
		rows.push(row)
		cohortPurchases(
			['cohort-a', 'Valid'],
			[productId, 'Valid'],
			[productId, 'Restricted'],
			[productId, 'Refunded'],
		)

		await run()
		await run()

		expect(f.removeRole.mock.calls).toEqual([[userId, DISCORD_LEGEND_ROLE_ID]])
		expect(row.deletedAt).toBeInstanceOf(Date)
	})

	it('keeps Legend when a duplicate cohort purchase is refunded and the count stays at 3', async () => {
		const row = legend()
		rows.push(row)
		cohortPurchases(
			['cohort-a', 'Valid'],
			['cohort-b', 'Restricted'],
			[productId, 'Valid'],
			[productId, 'Refunded'],
		)

		await run()

		expect(f.removeRole).not.toHaveBeenCalled()
		expect(row.deletedAt).toBeNull()
	})

	it('keeps Legend when a refund drops the count from 4 to 3', async () => {
		const row = legend()
		rows.push(row)
		cohortPurchases(
			['cohort-a', 'Valid'],
			['cohort-b', 'Valid'],
			['cohort-c', 'Restricted'],
			[productId, 'Refunded'],
		)

		await run()

		expect(f.countCohortPurchases).toHaveBeenCalledTimes(1)
		expect(f.removeRole).not.toHaveBeenCalled()
		expect(row.deletedAt).toBeNull()
	})

	it('retries rather than recounting before the refund status is persisted', async () => {
		const row = legend()
		rows.push(row)

		await expect(run({ persistedStatus: 'Valid' })).rejects.toThrow(
			'status is not yet persisted',
		)
		expect(f.countCohortPurchases).not.toHaveBeenCalled()
		expect(f.removeRole).not.toHaveBeenCalled()
		expect(row.deletedAt).toBeNull()
	})

	it('does not retire the Legend entitlement if Discord removal fails', async () => {
		const row = legend()
		rows.push(row)
		cohortPurchases(
			['cohort-a', 'Valid'],
			['cohort-b', 'Restricted'],
			[productId, 'Refunded'],
		)
		f.removeRole.mockResolvedValueOnce({
			status: 'error',
			reason: 'Rate limited',
		})

		await expect(run()).rejects.toThrow('Rate limited')
		expect(row.deletedAt).toBeNull()
	})

	it('does not recheck or touch Legend for a non-cohort refund', async () => {
		const row = legend()
		rows.push(
			row,
			entitlement({ id: 'workshop', entitlementType: workshopRoleType }),
		)

		expect(await run({ productType: 'workshop' })).toMatchObject({
			rolesRemoved: 1,
		})
		expect(f.countCohortPurchases).not.toHaveBeenCalled()
		expect(f.removeRole.mock.calls).toEqual([[userId, roleId]])
		expect(row.deletedAt).toBeNull()
	})
})
