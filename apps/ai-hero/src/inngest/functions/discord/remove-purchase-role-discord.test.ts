import { PURCHASE_STATUS_UPDATED_EVENT } from '@coursebuilder/core/events/commerce'
import type { SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
	findEntitlements: vi.fn(),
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
					id: dialect.sqlToQuery(where).params[0],
				}),
				findMany: async () => [
					{ id: cohortRoleType },
					{ id: workshopRoleType },
				],
			},
			entitlements: { findMany: f.findEntitlements },
		},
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

import { removePurchaseRoleDiscord } from './remove-purchase-role-discord'

const dialect = new MySqlDialect()
const cohortRoleType = 'cohort_discord_role'
const workshopRoleType = 'workshop_discord_role'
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
	metadata: { discordRoleId: string }
	deletedAt: Date | null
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
}: { status?: string; productType?: string; persistedStatus?: string } = {}) {
	const input = {
		event: {
			name: PURCHASE_STATUS_UPDATED_EVENT,
			data: { stripeChargeId: 'charge-test', status },
		},
		step: { run: async (_name: string, fn: () => unknown) => fn() },
		db: {
			getPurchaseForStripeCharge: async () => ({
				id: purchaseId,
				userId,
				productId: 'product-test',
				status: persistedStatus,
			}),
			getUserById: async () => ({ id: userId }),
			getProduct: async () => ({ type: productType }),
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
				if (sql.includes('`sourceType` =') && !params.includes(row.sourceType))
					return false
				if (sql.includes('`sourceId` =') && !params.includes(row.sourceId))
					return false
				if (
					sql.includes('`entitlementType` in') &&
					!params.includes(row.entitlementType)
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
