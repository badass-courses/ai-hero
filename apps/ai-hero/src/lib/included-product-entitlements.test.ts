import { DISCORD_LEGEND_ROLE_ID } from '@/lib/discord-legend'
import { createHash } from 'node:crypto'
import { getTableName, type SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// In-memory adapter evaluates the actual Drizzle predicates and records locks.
// Transactions serialize and roll back; this is not a real MySQL isolation test.
const fake = vi.hoisted(() => ({
	tables: new Map<string, Record<string, unknown>[]>(),
	locks: [] as string[],
	queue: Promise.resolve(),
	beforeTransaction: undefined as (() => void) | undefined,
	insertFailure: undefined as unknown,
	updateFailure: undefined as unknown,
	updateCalls: 0,
	failUpdateAt: 0,
	createFunction: vi.fn((config, triggers, handler) => ({
		config,
		triggers,
		handler,
	})),
	duplicateRow: undefined as Record<string, unknown> | undefined,
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	send: vi.fn(async () => ({ ids: [] })),
	getDiscordAccount: vi.fn(
		async (
			_userId: string,
		): Promise<{ providerAccountId: string } | undefined> => ({
			providerAccountId: 'discord-user-test',
		}),
	),
	removeDiscordRole: vi.fn(async (_userId?: string, _roleId?: string) => ({
		success: true,
		status: 'success',
	})),
	countActiveCohorts: vi.fn(),
	// The ContactEvent log behind DrizzleCaptureMarketingRepository.
	marketing: undefined as unknown,
	marketingFailure: undefined as unknown,
}))
const dialect = new MySqlDialect()
function matches(row: Record<string, unknown>, predicate?: SQL) {
	if (!predicate) return true
	const { sql, params } = dialect.sqlToQuery(predicate)
	if (
		sql.includes("'$.discordRoleId'") &&
		(row.metadata as { discordRoleId?: unknown } | undefined)?.discordRoleId !==
			params.at(-1)
	)
		return false
	let parameter = 0
	return [
		...sql.matchAll(
			/`[^`]+`\.`([^`]+)` (= \?|is not null|is null|in \([?, ]+\))/g,
		),
	].every((match) => {
		const key = match[1]!
		if (match[2] === 'is null') return row[key] == null
		if (match[2] === 'is not null') return row[key] != null
		if (match[2]!.startsWith('in ')) {
			const size = [...match[2]!.matchAll(/\?/g)].length
			const values = params.slice(parameter, parameter + size)
			parameter += size
			return values.includes(row[key])
		}
		return row[key] === params[parameter++]
	})
}
function rows(table: Parameters<typeof getTableName>[0]) {
	const name = getTableName(table)
	if (!fake.tables.has(name)) fake.tables.set(name, [])
	return fake.tables.get(name)!
}
function executor(inTransaction = false) {
	return {
		select: () => ({
			from: (table: Parameters<typeof getTableName>[0]) => ({
				where: (predicate: SQL) => ({
					for: async (mode: string) => {
						expect(['update', 'share']).toContain(mode)
						if (dialect.sqlToQuery(predicate).sql.includes('`bulkCouponId`')) {
							expect(mode).toBe('update')
							expect(inTransaction).toBe(true)
						}
						fake.locks.push(dialect.sqlToQuery(predicate).sql)
						return rows(table)
							.filter((row) => matches(row, predicate))
							.map((row) => ({ ...row }))
					},
				}),
			}),
		}),
		insert: (table: Parameters<typeof getTableName>[0]) => ({
			values: async (value: Record<string, unknown>) => {
				if (fake.insertFailure) throw fake.insertFailure
				if (fake.duplicateRow) {
					rows(table).push(fake.duplicateRow)
					fake.duplicateRow = undefined
					throw { cause: { code: 'ER_DUP_ENTRY' } }
				}
				if (rows(table).some((row) => row.id === value.id))
					throw { code: 'ER_DUP_ENTRY' }
				rows(table).push({
					...value,
					expiresAt: value.expiresAt ?? null,
					deletedAt: value.deletedAt ?? null,
				})
			},
		}),
		delete: (table: Parameters<typeof getTableName>[0]) => ({
			where: async (predicate: SQL) => {
				fake.tables.set(
					getTableName(table),
					rows(table).filter((row) => !matches(row, predicate)),
				)
			},
		}),
		update: (table: Parameters<typeof getTableName>[0]) => ({
			set: (values: Record<string, unknown>) => ({
				where: async (predicate: SQL) => {
					fake.updateCalls++
					if (fake.failUpdateAt === fake.updateCalls)
						throw new Error('review: failure after parent deletion')
					if (fake.updateFailure) throw fake.updateFailure
					let rowsAffected = 0
					for (const row of rows(table))
						if (matches(row, predicate)) {
							Object.assign(row, values)
							rowsAffected++
						}
					return { rowsAffected }
				},
			}),
		}),
	}
}
vi.mock('@/db', () => ({
	db: {
		select: (fields?: { count: SQL }) => {
			if (!fields) return executor().select()
			expect(dialect.sqlToQuery(fields.count).sql).toContain('count(distinct ')
			return {
				from: () => ({
					innerJoin: () => ({ where: fake.countActiveCohorts }),
				}),
			}
		},
		get insert() {
			return executor().insert
		},
		get update() {
			return executor().update
		},
		get delete() {
			return executor().delete
		},
		query: {
			purchases: {
				findFirst: async ({ where }: { where: SQL }) =>
					rows(purchases).find((row) => matches(row, where)),
				findMany: async ({ where }: { where: SQL }) =>
					rows(purchases).filter((row) => matches(row, where)),
			},
			organizationMemberships: {
				findFirst: async ({ where }: { where: SQL }) =>
					rows(organizationMemberships).find((row) => matches(row, where)),
			},
			products: {
				findFirst: async ({ where }: { where: SQL }) =>
					rows(products).find((row) => matches(row, where)),
			},
			entitlementTypes: {
				findFirst: async ({ where }: { where: SQL }) =>
					rows(entitlementTypes).find((row) => matches(row, where)),
				findMany: async ({ where }: { where: SQL }) =>
					rows(entitlementTypes).filter((row) => matches(row, where)),
			},
			users: {
				findMany: async ({ where }: { where: SQL }) =>
					rows(users).filter((row) => matches(row, where)),
			},
			entitlements: {
				findMany: async ({ where }: { where: SQL }) =>
					rows(entitlements).filter((row) => matches(row, where)),
			},
			coupon: {
				findFirst: async ({ where }: { where: SQL }) =>
					rows(coupon).find((row) => matches(row, where)),
			},
		},
		transaction: async (
			work: (tx: ReturnType<typeof executor>) => Promise<unknown>,
		) => {
			const previous = fake.queue
			let release = () => {}
			fake.queue = new Promise<void>((resolve) => {
				release = resolve
			})
			await previous
			fake.beforeTransaction?.()
			fake.beforeTransaction = undefined
			const snapshot = structuredClone(fake.tables)
			try {
				return await work(executor(true))
			} catch (error) {
				fake.tables = snapshot
				throw error
			} finally {
				release()
			}
		},
	},
}))
vi.mock('@/server/logger', () => ({ log: fake.log }))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: { createFunction: fake.createFunction, send: fake.send },
}))
vi.mock('@/lib/discord-query', () => ({
	getDiscordAccount: fake.getDiscordAccount,
}))
vi.mock('@/lib/discord-utils', () => ({
	removeDiscordRole: fake.removeDiscordRole,
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {
		constructor() {
			if (fake.marketingFailure) throw fake.marketingFailure
			return fake.marketing as object
		}
	},
}))

import {
	contentResource,
	contentResourceProduct,
	coupon,
	entitlements,
	entitlementTypes,
	organization,
	organizationMemberships,
	products,
	purchases,
	purchaseUserTransfer,
	users,
} from '@/db/schema'
import { refundBulkPurchaseEntitlements } from '@/lib/bulk-purchase-refund'
import { crashCourseAlumniCreditId } from '@/lib/crash-course-seat-alumni-credit'
import { refundEntitlements } from '@/inngest/functions/refund/refund-entitlements'
import {
	PURCHASE_STATUS_UPDATED_EVENT,
	REFUND_PROCESSED_EVENT,
	PurchaseStatusUpdatedEventSchema,
	RefundProcessedEventSchema,
} from '@coursebuilder/core/events/commerce'
import { softDeleteEntitlementsForPurchase } from '@/lib/entitlements'
import { db } from '@/db'
import { and, eq, sql } from 'drizzle-orm'
import {
	grantIncludedProductEntitlements,
	transferIncludedProductEntitlements,
} from './included-product-entitlements'
import { recordIncludedProductEntitlementEvents } from './included-product-entitlement-events'
import { InMemorySubscriberMarketingRepository } from './subscriber-marketing/dry-run'

const context = {
	purchaseId: 'learner-purchase',
	productId: 'product-s00zs',
	userId: 'learner',
	organizationId: 'learner-org',
	organizationMembershipId: 'learner-member',
}
const bundleId = (userId = context.userId) =>
	'c5_cc_' +
	createHash('sha256')
		.update(JSON.stringify([context.purchaseId, userId, 'workshop-2ozd9']))
		.digest('hex')
function seed(
	table: Parameters<typeof getTableName>[0],
	...values: Record<string, unknown>[]
) {
	rows(table).push(...values)
}
function purchase() {
	return rows(purchases)[0]!
}
function active() {
	return rows(entitlements).filter((row) => !row.deletedAt)
}
function seat() {
	purchase().redeemedBulkCouponId = 'seat-coupon'
	seed(coupon, {
		id: 'seat-coupon',
		organizationId: context.organizationId,
		restrictedToProductId: context.productId,
	})
	seed(purchases, {
		id: 'parent',
		userId: 'billing-owner',
		productId: context.productId,
		organizationId: context.organizationId,
		bulkCouponId: 'seat-coupon',
		status: 'Valid',
		redeemedBulkCouponId: null,
	})
}
function target() {
	purchase().userId = 'target'
	purchase().organizationId = 'target-org'
	seed(users, { id: 'target' })
	seed(organization, {
		id: 'target-org',
		personalOrganizationUserId: 'target',
	})
	seed(organizationMemberships, {
		id: 'target-member',
		userId: 'target',
		organizationId: 'target-org',
	})
	seed(purchaseUserTransfer, {
		id: 'transfer',
		purchaseId: context.purchaseId,
		transferState: 'VERIFIED',
		sourceUserId: 'learner',
		targetUserId: 'target',
	})
	return {
		...context,
		userId: 'target',
		organizationId: 'target-org',
		organizationMembershipId: 'target-member',
		transferId: 'transfer',
		sourceUserId: 'learner',
	}
}
beforeEach(() => {
	fake.tables = new Map()
	fake.locks = []
	fake.queue = Promise.resolve()
	fake.beforeTransaction = undefined
	fake.insertFailure = undefined
	fake.updateFailure = undefined
	fake.updateCalls = 0
	fake.failUpdateAt = 0
	vi.restoreAllMocks()
	fake.duplicateRow = undefined
	vi.clearAllMocks()
	seed(purchases, {
		id: context.purchaseId,
		productId: context.productId,
		userId: context.userId,
		organizationId: context.organizationId,
		status: 'Valid',
		bulkCouponId: null,
		redeemedBulkCouponId: null,
	})
	seed(users, { id: context.userId })
	seed(organization, {
		id: context.organizationId,
		personalOrganizationUserId: context.userId,
	})
	seed(organizationMemberships, {
		id: context.organizationMembershipId,
		userId: context.userId,
		organizationId: context.organizationId,
	})
	seed(entitlementTypes, {
		id: 'workshop-access-type',
		name: 'workshop_content_access',
	})
	seed(products, { id: 'product-ma254', type: 'self-paced' })
	seed(contentResource, {
		id: 'workshop-2ozd9',
		type: 'workshop',
		deletedAt: null,
		fields: { startsAt: null },
	})
	seed(contentResourceProduct, {
		productId: 'product-ma254',
		resourceId: 'workshop-2ozd9',
		deletedAt: null,
	})
})

describe('included product fulfillment policy', () => {
	it.each(['Valid', 'Restricted'])(
		'grants direct %s purchases the exact purchase-scoped workshop row',
		async (status) => {
			purchase().status = status
			await grantIncludedProductEntitlements(context)
			expect(active()).toEqual([
				expect.objectContaining({
					id: bundleId(),
					userId: context.userId,
					sourceType: 'PURCHASE',
					sourceId: context.purchaseId,
					organizationId: context.organizationId,
					organizationMembershipId: context.organizationMembershipId,
					entitlementType: 'workshop-access-type',
					expiresAt: null,
					deletedAt: null,
					metadata: {
						contentIds: ['workshop-2ozd9'],
						bundlePolicy: 'c5-includes-crash-course-v1',
						includedByProductId: context.productId,
					},
				}),
			])
		},
	)
	it('accepts a newly ensured personal organization for a direct purchase without an organization', async () => {
		purchase().organizationId = null
		await grantIncludedProductEntitlements(context)
		expect(active()).toHaveLength(1)
	})
	it('grants first and later redeemed seats using learner purchase IDs and team memberships', async () => {
		seat()
		rows(organization)[0]!.personalOrganizationUserId = null
		await grantIncludedProductEntitlements(context)
		const later = {
			...context,
			purchaseId: 'later-seat',
			userId: 'later-learner',
			organizationMembershipId: 'later-member',
		}
		seed(purchases, {
			...purchase(),
			id: later.purchaseId,
			userId: later.userId,
		})
		seed(users, { id: later.userId })
		seed(organizationMemberships, {
			id: later.organizationMembershipId,
			userId: later.userId,
			organizationId: later.organizationId,
		})
		await grantIncludedProductEntitlements(later)
		expect(active().map((row) => row.sourceId)).toEqual([
			context.purchaseId,
			later.purchaseId,
		])
		expect(fake.locks[1]).toContain('`AI_Purchase`.`id`')
		expect(fake.locks.every((sql) => !sql.includes('bulkCouponId'))).toBe(true)
	})
	it.each([
		'invoice-no-org',
		'multi-parent',
		'one-parent-refunded',
		'all-parents-refunded',
		'changed-parent-coupon',
	])('checks the coupon chain for %s', async (variant) => {
		seat()
		const parent = rows(purchases)[1]!
		parent.organizationId = null
		rows(coupon)[0]!.organizationId = null
		if (variant !== 'invoice-no-org')
			seed(purchases, { ...parent, id: 'added-seats' })
		if (variant === 'one-parent-refunded') parent.status = 'Refunded'
		if (variant === 'all-parents-refunded')
			for (const row of rows(purchases).slice(1)) row.status = 'Refunded'
		if (variant === 'changed-parent-coupon')
			fake.beforeTransaction = () => {
				for (const row of rows(purchases).slice(1))
					row.bulkCouponId = 'different-coupon'
			}
		if (
			variant === 'all-parents-refunded' ||
			variant === 'changed-parent-coupon'
		) {
			await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
				'seat origin',
			)
			expect(active()).toHaveLength(0)
		} else {
			await grantIncludedProductEntitlements(context)
			expect(active()).toHaveLength(1)
		}
		expect(fake.locks.every((sql) => !sql.includes('bulkCouponId'))).toBe(true)
	})
	it('does not grant a billing buyer without a redeemed seat', async () => {
		purchase().bulkCouponId = 'bulk-coupon'
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
			'learner purchase',
		)
		expect(active()).toEqual([])
	})
	it('leaves unrelated products alone', async () => {
		await expect(
			grantIncludedProductEntitlements({
				...context,
				productId: 'product-other',
			}),
		).resolves.toEqual([])
		expect(fake.locks).toEqual([])
		expect(active()).toEqual([])
	})
	it('dedupes retries, concurrent deliveries and a lost checkpoint', async () => {
		await Promise.all([
			grantIncludedProductEntitlements(context),
			grantIncludedProductEntitlements(context),
		])
		await grantIncludedProductEntitlements(context)
		expect(active()).toHaveLength(1)
		expect(active()[0]!.id).toBe(bundleId())
	})
	it('rolls back failed writes and retries cleanly', async () => {
		fake.insertFailure = new Error('temporary failure')
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
			'temporary failure',
		)
		expect(active()).toEqual([])
		fake.insertFailure = undefined
		await grantIncludedProductEntitlements(context)
		expect(active()).toHaveLength(1)
	})
	it('verifies the contract on a duplicate-key readback and propagates other failures', async () => {
		await grantIncludedProductEntitlements(context)
		fake.duplicateRow = active()[0]
		rows(entitlements).length = 0
		await grantIncludedProductEntitlements(context)
		expect(active()).toHaveLength(1)
		rows(entitlements).length = 0
		fake.duplicateRow = { id: bundleId(), userId: 'wrong-owner' }
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
			'contract mismatch',
		)
	})
	it.each(['Refunded', 'Disputed', 'Banned'])(
		'rejects fresh terminal purchase status %s',
		async (status) => {
			fake.beforeTransaction = () => {
				purchase().status = status
			}
			await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
				'learner purchase',
			)
			expect(active()).toEqual([])
		},
	)
	it.each(['owner', 'organization', 'membership', 'user', 'personal-org'])(
		'rejects mismatched %s context',
		async (variant) => {
			if (variant === 'owner') purchase().userId = 'other'
			if (variant === 'organization') purchase().organizationId = 'other'
			if (variant === 'membership')
				rows(organizationMemberships)[0]!.userId = 'other'
			if (variant === 'user') rows(users).length = 0
			if (variant === 'personal-org') {
				purchase().organizationId = null
				rows(organization)[0]!.personalOrganizationUserId = 'other'
			}
			await expect(grantIncludedProductEntitlements(context)).rejects.toThrow()
			expect(active()).toEqual([])
		},
	)
	it.each([
		'parent-status',
		'parent-product',
		'coupon-product',
		'parent-missing',
	])('fails closed on invalid seat %s', async (variant) => {
		seat()
		const parent = rows(purchases)[1]!
		if (variant === 'parent-status') parent.status = 'Refunded'
		if (variant === 'parent-product') parent.productId = 'other'
		if (variant === 'coupon-product')
			rows(coupon)[0]!.restrictedToProductId = 'other'
		if (variant === 'parent-missing') rows(purchases).pop()
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
			'seat origin',
		)
		expect(active()).toEqual([])
	})
	it.each(['type', 'resource', 'relation', 'product'])(
		'fails closed on missing included %s',
		async (variant) => {
			rows(
				{
					type: entitlementTypes,
					resource: contentResource,
					relation: contentResourceProduct,
					product: products,
				}[variant]!,
			).length = 0
			await expect(grantIncludedProductEntitlements(context)).rejects.toThrow()
			expect(active()).toEqual([])
		},
	)
	it.each([
		'userId',
		'sourceId',
		'organizationId',
		'organizationMembershipId',
		'expiresAt',
		'metadata',
	])('rejects existing row drift in %s', async (key) => {
		await grantIncludedProductEntitlements(context)
		active()[0]![key] = key === 'expiresAt' ? new Date() : 'drift'
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
			'contract mismatch',
		)
	})
	it('never revives a tombstone from an old fulfillment event', async () => {
		await grantIncludedProductEntitlements(context)
		await softDeleteEntitlementsForPurchase(context.purchaseId)
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
			'revoked',
		)
		expect(active()).toEqual([])
	})
	it.each(['standalone', 'cohort'])(
		'refunds %s without removing the other purchase grant',
		async (which) => {
			seed(entitlements, {
				id: 'standalone-crash',
				userId: context.userId,
				sourceId: 'standalone',
				sourceType: 'PURCHASE',
				deletedAt: null,
				metadata: { contentIds: ['workshop-2ozd9'] },
			})
			await grantIncludedProductEntitlements(context)
			await softDeleteEntitlementsForPurchase(
				which === 'standalone' ? 'standalone' : context.purchaseId,
			)
			expect(active().map((row) => row.id)).toEqual([
				which === 'standalone' ? bundleId() : 'standalone-crash',
			])
		},
	)
	it('bulk refund removes derived rows using the existing refund helper, not unrelated Crash purchases', async () => {
		seat()
		await grantIncludedProductEntitlements(context)
		seed(entitlements, {
			id: 'standalone-crash',
			userId: context.userId,
			sourceId: 'standalone',
			sourceType: 'PURCHASE',
			deletedAt: null,
		})
		const parent = rows(purchases)[1]!
		parent.status = 'Refunded' // commerce changes status before the refund event
		expect(await refundBulkPurchaseEntitlements(parent)).toMatchObject({
			success: true,
			totalPurchasesRefunded: 2,
		})
		expect(active().map((row) => row.id)).toEqual(['standalone-crash'])
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
			'seat origin',
		)
	})
})

describe('team refund and the seat holder\'s Crash Course credit', () => {
	const cohort = 'product-3vfob'
	const creditId = crashCourseAlumniCreditId(context.userId)
	function teamSeatWithCredit(credit: Record<string, unknown> = {}) {
		seat()
		for (const row of rows(purchases)) row.productId = cohort
		const parent = rows(purchases).find((row) => row.id === 'parent')!
		parent.status = 'Refunded'
		seed(entitlements, {
			id: creditId,
			userId: context.userId,
			sourceType: 'COUPON',
			sourceId: 'coupon_f5bae',
			entitlementType: 'credit-type',
			deletedAt: null,
			...credit,
		})
		return () => refundBulkPurchaseEntitlements(parent)
	}
	const credit = () => rows(entitlements).find((row) => row.id === creditId)!
	const ids = {
		originalPurchaseId: 'parent',
		purchaseId: context.purchaseId,
		userId: context.userId,
		creditEntitlementId: creditId,
	}

	it('ends an unused credit with the seat, and a retry reports no loss', async () => {
		const refund = teamSeatWithCredit()
		expect(await refund()).toMatchObject({ success: true })
		expect(credit().deletedAt).toBeInstanceOf(Date)
		expect(fake.log.info).toHaveBeenCalledWith(
			'bulk_refund.seat_credit_ended',
			ids,
		)
		expect(await refund()).toMatchObject({ success: true })
		expect(fake.log.warn).not.toHaveBeenCalledWith(
			'bulk_refund.seat_credit_possible_loss',
			expect.anything(),
		)
	})

	const usedAt = new Date('2026-09-01T00:00:00Z')
	const crashCourse = {
		id: 'crash-course-purchase',
		userId: context.userId,
		productId: 'product-ma254',
		status: 'Valid',
		bulkCouponId: null,
		redeemedBulkCouponId: null,
		totalAmount: '99',
		createdAt: new Date('2026-08-31T23:59:00Z'),
	}

	it('leaves a used credit alone and logs the possible loss with ids only', async () => {
		const refund = teamSeatWithCredit({ deletedAt: usedAt })
		seed(purchases, crashCourse)
		expect(await refund()).toMatchObject({ success: true })
		expect(credit().deletedAt).toEqual(usedAt)
		expect(fake.log.warn).toHaveBeenCalledWith(
			'bulk_refund.seat_credit_possible_loss',
			ids,
		)
	})

	it.each([
		['was refunded', { status: 'Refunded' }],
		['came after the credit ended', { createdAt: new Date('2026-09-02') }],
		['was a team seat', { redeemedBulkCouponId: 'other' }],
	])('logs no loss when the Crash Course purchase %s', async (_name, other) => {
		const refund = teamSeatWithCredit({ deletedAt: usedAt })
		seed(purchases, { ...crashCourse, ...other })
		expect(await refund()).toMatchObject({ success: true })
		expect(credit().deletedAt).toEqual(usedAt)
		expect(fake.log.warn).not.toHaveBeenCalledWith(
			'bulk_refund.seat_credit_possible_loss',
			expect.anything(),
		)
	})

	it.each([
		['another cohort seat', { redeemedBulkCouponId: 'other', totalAmount: '0' }],
		['a paid cohort purchase', { status: 'Restricted', totalAmount: '200' }],
	])('keeps the credit when the holder still has %s', async (_name, other) => {
		const refund = teamSeatWithCredit()
		seed(purchases, {
			id: 'other-cohort',
			userId: context.userId,
			productId: 'product-pqkk5',
			status: 'Valid',
			bulkCouponId: null,
			redeemedBulkCouponId: null,
			...other,
		})
		expect(await refund()).toMatchObject({ success: true })
		expect(credit().deletedAt).toBeNull()
	})

	it.each([
		['a refunded cohort seat', { status: 'Refunded', totalAmount: '0', redeemedBulkCouponId: 'other' }],
		['a team order they bought for others', { bulkCouponId: 'theirs', totalAmount: '2000' }],
		['a free comp', { totalAmount: '0' }],
	])('does not count %s, which grants no credit', async (_name, other) => {
		const refund = teamSeatWithCredit()
		seed(purchases, {
			id: 'other-cohort',
			userId: context.userId,
			productId: 'product-pqkk5',
			status: 'Valid',
			bulkCouponId: null,
			redeemedBulkCouponId: null,
			...other,
		})
		expect(await refund()).toMatchObject({ success: true })
		expect(credit().deletedAt).toBeInstanceOf(Date)
	})
})

describe('bulk refund Discord for redeemed seats', () => {
	const cohortTypeId = 'type-for-cohort-roles'
	const workshopTypeId = 'type-for-workshop-roles'

	function teamRefund() {
		seat()
		seed(
			entitlementTypes,
			{ id: cohortTypeId, name: 'cohort_discord_role' },
			{ id: workshopTypeId, name: 'workshop_discord_role' },
		)
		seed(
			entitlements,
			{
				id: 'seat-cohort-role',
				userId: context.userId,
				sourceId: context.purchaseId,
				sourceType: 'PURCHASE',
				entitlementType: cohortTypeId,
				metadata: { discordRoleId: 'cohort-role-test' },
			},
			{
				id: 'seat-workshop-role',
				userId: context.userId,
				sourceId: context.purchaseId,
				sourceType: 'PURCHASE',
				entitlementType: workshopTypeId,
				metadata: { discordRoleId: 'workshop-role-test' },
			},
		)
		const parent = rows(purchases).find((row) => row.id === 'parent')!
		parent.status = 'Refunded'
		return refundBulkPurchaseEntitlements(parent)
	}

	it('removes both Discord role types for a redeemed seat even when cleanup already retired its row', async () => {
		seed(entitlements, {
			id: 'retired-role',
			userId: context.userId,
			sourceId: context.purchaseId,
			sourceType: 'PURCHASE',
			entitlementType: workshopTypeId,
			metadata: { discordRoleId: 'workshop-role-test' },
			deletedAt: new Date(),
		})

		expect(await teamRefund()).toMatchObject({
			success: true,
			totalPurchasesRefunded: 2,
		})
		expect(fake.removeDiscordRole.mock.calls).toEqual([
			[context.userId, 'workshop-role-test'],
			[context.userId, 'cohort-role-test'],
		])
		expect(active()).toEqual([])
	})

	it('preserves a live grant from another purchase even under a different Discord role type', async () => {
		seed(entitlements, {
			id: 'other-entitlement',
			userId: context.userId,
			sourceId: 'other-purchase',
			sourceType: 'PURCHASE',
			entitlementType: workshopTypeId,
			metadata: { discordRoleId: 'cohort-role-test' },
		})

		expect(await teamRefund()).toMatchObject({ success: true })
		expect(fake.removeDiscordRole.mock.calls).toEqual([
			[context.userId, 'workshop-role-test'],
		])
		expect(active().map((row) => row.id)).toEqual(['other-entitlement'])
	})

	it('rechecks a cohort seat holder’s Legend even if the seat granted no Legend row', async () => {
		seed(products, { id: context.productId, type: 'cohort' })
		seed(entitlements, {
			id: 'seat-holder-legend',
			userId: context.userId,
			sourceId: 'manual-legend',
			sourceType: 'MANUAL',
			entitlementType: cohortTypeId,
			metadata: { discordRoleId: DISCORD_LEGEND_ROLE_ID },
		})
		fake.countActiveCohorts.mockImplementationOnce(async (where: SQL) => {
			expect(dialect.sqlToQuery(where).params).toEqual([
				context.userId,
				'Valid',
				'Restricted',
				'cohort',
			])
			expect(purchase().status).toBe('Refunded')
			return [{ count: 2 }]
		})

		expect(await teamRefund()).toMatchObject({ success: true })
		expect(fake.countActiveCohorts).toHaveBeenCalledTimes(1)
		expect(fake.removeDiscordRole).toHaveBeenCalledWith(
			context.userId,
			DISCORD_LEGEND_ROLE_ID,
		)
		expect(active()).toEqual([])
	})

	it('finishes all roles, seats and bookkeeping before surfacing Discord failures', async () => {
		seed(purchases, {
			id: 'second-seat',
			userId: 'second-user',
			productId: context.productId,
			organizationId: context.organizationId,
			redeemedBulkCouponId: 'seat-coupon',
			status: 'Valid',
		})
		seed(entitlements, {
			id: 'second-seat-role',
			userId: 'second-user',
			sourceId: 'second-seat',
			sourceType: 'PURCHASE',
			entitlementType: cohortTypeId,
			metadata: { discordRoleId: 'second-role' },
		})
		fake.removeDiscordRole.mockRejectedValueOnce(
			new Error('Discord unavailable'),
		)
		fake.removeDiscordRole.mockRejectedValueOnce(
			new Error('Discord rate limited'),
		)

		await expect(teamRefund()).rejects.toMatchObject({
			message: expect.stringContaining('2 Discord cleanup failures'),
			errors: [
				expect.objectContaining({ message: 'Discord unavailable' }),
				expect.objectContaining({ message: 'Discord rate limited' }),
			],
		})
		expect(fake.removeDiscordRole).toHaveBeenCalledWith(
			context.userId,
			'workshop-role-test',
		)
		expect(fake.removeDiscordRole).toHaveBeenCalledWith(
			'second-user',
			'second-role',
		)
		expect(fake.log.info).toHaveBeenCalledWith(
			'bulk_refund.completed',
			expect.objectContaining({
				totalPurchasesRefunded: 3,
				totalEntitlementsRemoved: 3,
				couponRevoked: true,
			}),
		)
		expect(rows(coupon)[0]?.status).toBe(0)
	})

	it('checks Discord linkage and makes no Discord role call for an unlinked seat holder', async () => {
		fake.getDiscordAccount.mockResolvedValueOnce(undefined)

		expect(await teamRefund()).toMatchObject({ success: true })
		expect(fake.getDiscordAccount).toHaveBeenCalledWith(context.userId)
		expect(fake.removeDiscordRole).not.toHaveBeenCalled()
		expect(active()).toEqual([])
	})
})

describe('included product discord role', () => {
	const roleId = '1535229555642601502'
	const discordId = (userId = context.userId) =>
		'c5_cc_dr_' +
		createHash('sha256')
			.update(
				JSON.stringify([
					context.purchaseId,
					userId,
					'discord:' + roleId,
				]),
			)
			.digest('hex')
	const discordRows = () =>
		rows(entitlements).filter((row) => row.entitlementType === 'discord-type')
	beforeEach(() => {
		seed(entitlementTypes, {
			id: 'discord-type',
			name: 'workshop_discord_role',
		})
		rows(products).find((row) => row.id === 'product-ma254')!.fields = {
			discordRoleId: roleId,
		}
	})
	it('creates the role entitlement once and requests the add-role event', async () => {
		await grantIncludedProductEntitlements(context)
		expect(discordRows()).toEqual([
			expect.objectContaining({
				id: discordId(),
				userId: context.userId,
				sourceType: 'PURCHASE',
				sourceId: context.purchaseId,
				metadata: expect.objectContaining({ discordRoleId: roleId }),
			}),
		])
		expect(fake.send).toHaveBeenCalledWith({
			name: 'workshop/user-added',
			data: {
				workshopId: 'workshop-2ozd9',
				userId: context.userId,
				discordRoleId: roleId,
			},
		})
	})
	it('does not duplicate the role entitlement on retry or concurrent delivery', async () => {
		await Promise.all([
			grantIncludedProductEntitlements(context),
			grantIncludedProductEntitlements(context),
		])
		await grantIncludedProductEntitlements(context)
		expect(discordRows()).toHaveLength(1)
	})
	it('skips the role when the included product has no discordRoleId', async () => {
		rows(products).find((row) => row.id === 'product-ma254')!.fields = {}
		await grantIncludedProductEntitlements(context)
		expect(discordRows()).toEqual([])
		expect(fake.send).not.toHaveBeenCalled()
	})
	it('a refund removes the role entitlement with the content access', async () => {
		await grantIncludedProductEntitlements(context)
		await softDeleteEntitlementsForPurchase(context.purchaseId)
		expect(active()).toEqual([])
		expect(discordRows()[0]!.deletedAt).toBeInstanceOf(Date)
	})
	it('does not revive a revoked role entitlement on a late fulfillment event', async () => {
		await grantIncludedProductEntitlements(context)
		await softDeleteEntitlementsForPurchase(context.purchaseId)
		fake.send.mockClear()
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
			'revoked',
		)
		expect(fake.send).not.toHaveBeenCalled()
	})
	it('a transfer retires the source role, grants the target and removes the source role', async () => {
		await grantIncludedProductEntitlements(context)
		fake.send.mockClear()
		await transferIncludedProductEntitlements(target())
		expect(
			discordRows().find((row) => row.id === discordId())!.deletedAt,
		).toBeInstanceOf(Date)
		expect(
			discordRows().find((row) => row.id === discordId('target'))!.deletedAt,
		).toBeNull()
		expect(fake.removeDiscordRole).toHaveBeenCalledWith(context.userId, roleId)
		expect(fake.send).toHaveBeenCalledWith({
			name: 'workshop/user-added',
			data: {
				workshopId: 'workshop-2ozd9',
				userId: 'target',
				discordRoleId: roleId,
			},
		})
	})
	it('throws when the source role removal fails and removes it on retry', async () => {
		await grantIncludedProductEntitlements(context)
		fake.removeDiscordRole.mockResolvedValueOnce({ status: 'error' } as any)
		const transfer = target()
		await expect(transferIncludedProductEntitlements(transfer)).rejects.toThrow(
			'removal failed',
		)
		fake.removeDiscordRole.mockClear()
		await transferIncludedProductEntitlements(transfer)
		expect(fake.removeDiscordRole).toHaveBeenCalledWith(context.userId, roleId)
	})
	it('still removes the source role when the target row is revoked', async () => {
		await grantIncludedProductEntitlements(context)
		const transfer = target()
		seed(entitlements, {
			id: discordId('target'),
			userId: 'target',
			organizationId: 'target-org',
			organizationMembershipId: 'target-member',
			sourceType: 'PURCHASE',
			sourceId: context.purchaseId,
			entitlementType: 'discord-type',
			expiresAt: null,
			deletedAt: new Date(),
			metadata: {
				discordRoleId: roleId,
				bundlePolicy: 'c5-includes-crash-course-v1',
				includedByProductId: context.productId,
			},
		})
		fake.send.mockClear()
		await transferIncludedProductEntitlements(transfer)
		expect(fake.removeDiscordRole).toHaveBeenCalledWith(context.userId, roleId)
		expect(fake.send).not.toHaveBeenCalled()
	})
	it('keeps the source role when another live grant covers it', async () => {
		seed(entitlements, {
			id: 'direct-crash-role',
			userId: context.userId,
			sourceType: 'PURCHASE',
			sourceId: 'direct',
			entitlementType: 'discord-type',
			deletedAt: null,
			metadata: { discordRoleId: roleId },
		})
		await grantIncludedProductEntitlements(context)
		await transferIncludedProductEntitlements(target())
		expect(fake.removeDiscordRole).not.toHaveBeenCalled()
	})
})

describe('refund event boundary', () => {
	// Real source-deletion and bulk helpers; fake transport and database only.
	const workflow = refundEntitlements as unknown as {
		triggers: { event: string; if?: string }[]
		handler: (context: any) => Promise<any>
	}
	function dispatch(
		name: string,
		status?: string,
		source = purchase(),
		step?: any,
	) {
		const trigger = workflow.triggers.find((trigger) => trigger.event === name)
		if (!trigger || (trigger.if && status !== 'Refunded'))
			return Promise.resolve(null)
		return workflow.handler({
			event: {
				name,
				data:
					name === PURCHASE_STATUS_UPDATED_EVENT
						? PurchaseStatusUpdatedEventSchema.parse({
								stripeChargeId: 'synthetic-charge',
								status,
							})
						: RefundProcessedEventSchema.parse({
								merchantChargeId: 'synthetic-charge',
							}),
			},
			step: step ?? {
				run: async (_name: string, work: () => unknown) => work(),
			},
			db: { getPurchaseForStripeCharge: async () => ({ ...source }) },
		})
	}
	it('registers both producers and filters status events to full refunds', () => {
		expect(workflow.triggers).toEqual([
			{ event: REFUND_PROCESSED_EVENT },
			{ event: 'aihero/early-access.revoke' },
			{
				event: PURCHASE_STATUS_UPDATED_EVENT,
				if: 'event.data.status == "Refunded"',
			},
		])
	})
	it('deletes all 17 source grants including C5 bundled Crash Course, preserves unrelated grants and dedupes both producers', async () => {
		await grantIncludedProductEntitlements(context)
		for (let i = 0; i < 15; i++)
			seed(entitlements, {
				id: `cohort-${i}`,
				sourceId: context.purchaseId,
				sourceType: 'PURCHASE',
				deletedAt: null,
			})
		seed(
			entitlements,
			{
				id: 'discord',
				sourceId: context.purchaseId,
				sourceType: 'PURCHASE',
				deletedAt: null,
			},
			{
				id: 'standalone',
				sourceId: 'other-purchase',
				sourceType: 'PURCHASE',
				deletedAt: null,
			},
			{
				id: 'manual',
				sourceId: context.purchaseId,
				sourceType: 'MANUAL',
				deletedAt: null,
			},
		)
		purchase().status = 'Refunded'
		expect(
			await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded'),
		).toMatchObject({ entitlementsDeleted: 17 })
		const deletedAt = rows(entitlements)[0]!.deletedAt
		expect(await dispatch(REFUND_PROCESSED_EVENT)).toMatchObject({
			entitlementsDeleted: 0,
		})
		expect(
			await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded'),
		).toMatchObject({ entitlementsDeleted: 0 })
		expect(rows(entitlements)[0]!.deletedAt).toBe(deletedAt)
		expect(active().map((row) => row.id)).toEqual(['standalone', 'manual'])
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow()
	})
	it('legacy full refunds still clean up and partial refunds do not revoke', async () => {
		await grantIncludedProductEntitlements(context)
		expect(await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Valid')).toBeNull()
		expect(await dispatch(REFUND_PROCESSED_EVENT)).toMatchObject({
			reason: 'purchase_not_refunded',
		})
		expect(active()).toHaveLength(1)
		purchase().status = 'Refunded'
		expect(await dispatch(REFUND_PROCESSED_EVENT)).toMatchObject({
			entitlementsDeleted: 1,
		})
	})
	it('retries a fresh purchase read when cleanup beats the status listener', async () => {
		await grantIncludedProductEntitlements(context)
		const completed = new Map<string, unknown>()
		const step = {
			run: async (name: string, work: () => Promise<unknown>) => {
				if (completed.has(name)) return completed.get(name)
				const result = await work()
				completed.set(name, result)
				return result
			},
		}
		await expect(
			dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', purchase(), step),
		).rejects.toThrow('not yet persisted')
		expect(active()).toHaveLength(1)
		expect(completed.size).toBe(0)
		purchase().status = 'Refunded'
		expect(
			await dispatch(
				PURCHASE_STATUS_UPDATED_EVENT,
				'Refunded',
				purchase(),
				step,
			),
		).toMatchObject({ entitlementsDeleted: 1 })
	})
	it.each(['Valid', 'Restricted'])(
		'preserves seats and coupon funded by another %s bulk parent',
		async (status) => {
			seat()
			await grantIncludedProductEntitlements(context)
			const parent = rows(purchases)[1]!
			parent.status = 'Refunded'
			seed(purchases, { ...parent, id: 'other-parent', status })
			seed(
				entitlements,
				{
					id: 'parent-grant',
					sourceId: parent.id,
					sourceType: 'PURCHASE',
					deletedAt: null,
				},
				{
					id: 'other-parent-grant',
					sourceId: 'other-parent',
					sourceType: 'PURCHASE',
					deletedAt: null,
				},
			)
			rows(coupon)[0]!.status = 1
			expect(
				await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', parent),
			).toMatchObject({ entitlementsDeleted: 1, totalPurchasesRefunded: 1 })
			expect(purchase().status).toBe('Valid')
			expect(rows(coupon)[0]!.status).toBe(1)
			expect(active().map((row) => row.id)).toEqual([
				bundleId(),
				'other-parent-grant',
			])
			expect(
				await dispatch(REFUND_PROCESSED_EVENT, undefined, parent),
			).toMatchObject({ entitlementsDeleted: 0 })
		},
	)
	it('revokes claimed-seat bundles when the last bulk parent is refunded', async () => {
		seat()
		await grantIncludedProductEntitlements(context)
		const parent = rows(purchases)[1]!
		parent.status = 'Refunded'
		expect(
			await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', parent),
		).toMatchObject({ entitlementsDeleted: 1, totalPurchasesRefunded: 2 })
		expect(active()).toEqual([])
		expect(
			await dispatch(REFUND_PROCESSED_EVENT, undefined, parent),
		).toMatchObject({ entitlementsDeleted: 0 })
	})
	it.each(['individual', 'bulk'])(
		'surfaces %s cleanup failures for retry',
		async (kind) => {
			await grantIncludedProductEntitlements(context)
			if (kind === 'bulk') seat()
			const source = kind === 'bulk' ? rows(purchases)[1]! : purchase()
			source.status = 'Refunded'
			fake.updateFailure = new Error('synthetic cleanup failure')
			await expect(
				dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', source),
			).rejects.toThrow('synthetic cleanup failure')
			expect(active()).toHaveLength(1)
			fake.updateFailure = undefined
			expect(
				await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', source),
			).toMatchObject({ entitlementsDeleted: 1 })
		},
	)
	it.each([100, 50])(
		'review: real commerce charge.refunded with %s cents refunded',
		async (amountRefunded) => {
			await grantIncludedProductEntitlements(context)
			purchase().merchantChargeId = 'synthetic-merchant-charge'
			const { processStripeWebhook } =
				await import('@coursebuilder/commerce/process-stripe-webhook')
			const sent: any[] = []
			const options = {
				adapter: {
					getMerchantAccount: async () => undefined,
					getPurchaseForStripeCharge: async () => ({ ...purchase() }),
					getMerchantCharge: async () => ({ id: 'synthetic-merchant-charge' }),
					updatePurchaseStatusForCharge: async (
						_id: string,
						status: string,
					) => {
						purchase().status = status
					},
				},
				provider: { options: { paymentsAdapter: {} } },
				inngest: {
					send: async (event: any) => {
						sent.push(event)
					},
				},
			}
			await processStripeWebhook(
				{
					id: 'synthetic-stripe-event',
					type: 'charge.refunded',
					data: {
						object: {
							id: 'synthetic-charge',
							amount: 100,
							amount_refunded: amountRefunded,
						},
					},
				},
				options as any,
			)
			if (amountRefunded === 100) {
				expect(sent).toEqual([
					{
						name: PURCHASE_STATUS_UPDATED_EVENT,
						data: { stripeChargeId: 'synthetic-charge', status: 'Refunded' },
					},
				])
				expect(await dispatch(sent[0].name, sent[0].data.status)).toMatchObject(
					{ entitlementsDeleted: 1 },
				)
			} else {
				expect(sent).toEqual([])
				expect(purchase().status).toBe('Valid')
				expect(active()).toHaveLength(1)
			}
		},
	)
	it.each(['Disputed', 'Banned', 'Valid', 'Restricted'])(
		'review: status %s never invokes content deletion',
		async (status) => {
			await grantIncludedProductEntitlements(context)
			purchase().status = status
			expect(await dispatch(PURCHASE_STATUS_UPDATED_EVENT, status)).toBeNull()
			expect(await dispatch(REFUND_PROCESSED_EVENT)).toMatchObject({
				reason: 'purchase_not_refunded',
			})
			expect(active()).toHaveLength(1)
		},
	)
	it('review: preserves another user purchase-source grant', async () => {
		await grantIncludedProductEntitlements(context)
		seed(entitlements, {
			id: 'other-user',
			userId: 'other-user',
			sourceId: 'other-user-purchase',
			sourceType: 'PURCHASE',
			deletedAt: null,
		})
		purchase().status = 'Refunded'
		await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded')
		expect(active().map((row) => row.id)).toEqual(['other-user'])
	})
	it('review: bulk retry after parent deletion keeps unrelated grants', async () => {
		seat()
		await grantIncludedProductEntitlements(context)
		const parent = rows(purchases)[1]!
		parent.status = 'Refunded'
		seed(
			entitlements,
			{
				id: 'parent-grant',
				sourceId: parent.id,
				sourceType: 'PURCHASE',
				deletedAt: null,
			},
			{
				id: 'unrelated',
				sourceId: 'paid-elsewhere',
				sourceType: 'PURCHASE',
				deletedAt: null,
			},
			{
				id: 'manual',
				sourceId: parent.id,
				sourceType: 'MANUAL',
				deletedAt: null,
			},
		)
		fake.updateCalls = 0
		fake.failUpdateAt = 3
		await expect(
			dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', parent),
		).rejects.toThrow('failure after parent deletion')
		expect(
			rows(entitlements).find((row) => row.id === 'parent-grant')!.deletedAt,
		).not.toBeNull()
		expect(active().map((row) => row.id)).toEqual([
			bundleId(),
			'unrelated',
			'manual',
		])
		fake.failUpdateAt = 0
		await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', parent)
		await dispatch(REFUND_PROCESSED_EVENT, undefined, parent)
		expect(active().map((row) => row.id)).toEqual(['unrelated', 'manual'])
	})
	it.each([undefined, 'Valid', 'Restricted', 'Refunded'])(
		'coupon credits revoke only without surviving eligibility (%s)',
		async (status) => {
			await grantIncludedProductEntitlements(context)
			seed(entitlements, {
				id: 'coupon-credit',
				userId: context.userId,
				sourceId: 'other-credit-coupon',
				sourceType: 'COUPON',
				entitlementType: 'special-credit',
				metadata: { eligibilityProductId: context.productId },
				deletedAt: null,
			})
			vi.spyOn(db.query.entitlementTypes, 'findFirst').mockResolvedValue({
				id: 'special-credit',
			} as any)
			vi.spyOn(db.query.entitlements, 'findMany').mockImplementation(
				({ where }: any) => {
					const predicate = where(entitlements, { and, eq, sql })
					const query = dialect.sqlToQuery(predicate)
					expect(query.params).toEqual([
						context.userId,
						'special-credit',
						'COUPON',
						context.productId,
					])
					expect(query.sql).not.toContain('`sourceId`')
					return Promise.resolve(
						rows(entitlements).filter((row) => matches(row, predicate)),
					) as any
				},
			)
			seed(
				purchases,
				{
					id: 'different-user',
					userId: 'different-user',
					productId: context.productId,
					status: 'Valid',
				},
				{
					id: 'different-product',
					userId: context.userId,
					productId: 'different-product',
					status: 'Valid',
				},
			)
			if (status)
				seed(purchases, {
					id: 'other-eligible-purchase',
					userId: context.userId,
					productId: context.productId,
					status,
				})
			purchase().status = 'Refunded'
			await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded')
			const credit = rows(entitlements).find(
				(row) => row.id === 'coupon-credit',
			)!
			if (status === 'Valid' || status === 'Restricted')
				expect(credit.deletedAt).toBeNull()
			else expect(credit.deletedAt).toBeInstanceOf(Date)
		},
	)
	it.each([
		'content',
		'manual',
		'Valid',
		'Restricted',
		'none',
		'expired',
		'deleted',
	])(
		'bulk membership survives only while other access needs it (%s)',
		async (remaining) => {
			seat()
			await grantIncludedProductEntitlements(context)
			const parent = rows(purchases)[1]!
			parent.status = 'Refunded'
			if (remaining === 'Valid' || remaining === 'Restricted') {
				seed(purchases, {
					id: 'separate-paid-purchase',
					userId: context.userId,
					organizationId: context.organizationId,
					status: remaining,
				})
			} else if (remaining !== 'none') {
				seed(entitlements, {
					id: 'separate-content',
					sourceId: 'separate-paid-purchase',
					sourceType: remaining === 'manual' ? 'MANUAL' : 'PURCHASE',
					organizationMembershipId: context.organizationMembershipId,
					deletedAt: remaining === 'deleted' ? new Date() : null,
					expiresAt: remaining === 'expired' ? new Date(0) : null,
				})
			}
			await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', parent)
			const membership = rows(organizationMemberships).find(
				(row) => row.id === context.organizationMembershipId,
			)
			if (['none', 'expired', 'deleted'].includes(remaining))
				expect(membership).toBeUndefined()
			else expect(membership).toBeDefined()
		},
	)
	it.each([
		['Valid', 'discovery'],
		['Restricted', 'discovery'],
		['Valid', 'transaction'],
		['Restricted', 'transaction'],
	])('seats survive a %s parent created after %s', async (status, boundary) => {
		seat()
		await grantIncludedProductEntitlements(context)
		const parent = rows(purchases)[1]!
		parent.status = 'Refunded'
		const addParent = () =>
			seed(purchases, { ...parent, id: 'new-valid-parent', status })
		if (boundary === 'transaction') fake.beforeTransaction = addParent
		else
			fake.log.info.mockImplementation(async (name) => {
				if (name === 'bulk_refund.starting_refund') addParent()
			})
		await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', parent)
		expect(
			rows(purchases).find((row) => row.id === 'new-valid-parent')!.status,
		).toBe(status)
		expect(purchase().status).toBe('Valid')
		expect(active().map((row) => row.id)).toContain(bundleId())
		expect(
			rows(organizationMemberships).find(
				(row) => row.id === context.organizationMembershipId,
			),
		).toBeDefined()
		expect(fake.locks).toContainEqual(expect.stringContaining('`bulkCouponId`'))
	})
	it('seat grant deletion rolls back when the seat status update fails', async () => {
		seat()
		await grantIncludedProductEntitlements(context)
		const parent = rows(purchases)[1]!
		parent.status = 'Refunded'
		fake.updateCalls = 0
		fake.failUpdateAt = 4 // parent deletion/status, then seat deletion/status
		await expect(
			dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', parent),
		).rejects.toThrow('failure after parent deletion')
		expect(purchase().status).toBe('Valid')
		expect(active().map((row) => row.id)).toContain(bundleId())
		fake.failUpdateAt = 0
		await dispatch(PURCHASE_STATUS_UPDATED_EVENT, 'Refunded', parent)
		expect(purchase().status).toBe('Refunded')
		expect(active()).toHaveLength(0)
	})
})

describe('included product individual transfer', () => {
	it('retires only the old purchase bundle, grants the target and dedupes retry', async () => {
		await grantIncludedProductEntitlements(context)
		seed(entitlements, {
			id: 'unrelated-crash',
			userId: context.userId,
			sourceId: 'standalone',
			sourceType: 'PURCHASE',
			deletedAt: null,
		})
		const transfer = target()
		await transferIncludedProductEntitlements(transfer)
		await transferIncludedProductEntitlements(transfer)
		expect(
			rows(entitlements).find((row) => row.id === bundleId())!.deletedAt,
		).toBeInstanceOf(Date)
		expect(active().map((row) => row.id)).toEqual([
			'unrelated-crash',
			bundleId('target'),
		])
		await expect(grantIncludedProductEntitlements(context)).rejects.toThrow(
			'learner purchase',
		)
	})
	it('permits a new verified transfer back to a prior owner, never an old event', async () => {
		await grantIncludedProductEntitlements(context)
		const first = target()
		await transferIncludedProductEntitlements(first)
		rows(purchaseUserTransfer)[0]!.transferState = 'COMPLETED'
		purchase().userId = context.userId
		purchase().organizationId = context.organizationId
		seed(purchaseUserTransfer, {
			id: 'transfer-back',
			purchaseId: context.purchaseId,
			transferState: 'VERIFIED',
			sourceUserId: 'target',
			targetUserId: context.userId,
		})
		await expect(transferIncludedProductEntitlements(first)).rejects.toThrow(
			'learner purchase',
		)
		await transferIncludedProductEntitlements({
			...context,
			transferId: 'transfer-back',
			sourceUserId: 'target',
		})
		expect(active().map((row) => row.id)).toEqual([bundleId()])
	})

	it('does not restore an operator-revoked row on transfer back', async () => {
		await grantIncludedProductEntitlements(context)
		await softDeleteEntitlementsForPurchase(context.purchaseId)
		const first = target()
		await transferIncludedProductEntitlements(first)
		rows(purchaseUserTransfer)[0]!.transferState = 'COMPLETED'
		purchase().userId = context.userId
		purchase().organizationId = context.organizationId
		seed(purchaseUserTransfer, {
			id: 'back',
			purchaseId: context.purchaseId,
			sourceUserId: 'target',
			targetUserId: context.userId,
			transferState: 'VERIFIED',
		})
		await expect(
			transferIncludedProductEntitlements({
				...context,
				transferId: 'back',
				sourceUserId: 'target',
			}),
		).rejects.toThrow('revoked')
		expect(active().map((row) => row.id)).toEqual([bundleId('target')])
	})
	it.each(['INITIATED', 'wrong-owner', 'wrong-purchase'])(
		'rejects a retirement marker pointing to %s',
		async (variant) => {
			await grantIncludedProductEntitlements(context)
			await transferIncludedProductEntitlements(target())
			const retirement = rows(purchaseUserTransfer)[0]!
			retirement.transferState =
				variant === 'INITIATED' ? 'INITIATED' : 'COMPLETED'
			if (variant === 'wrong-owner') retirement.sourceUserId = 'other'
			if (variant === 'wrong-purchase') retirement.purchaseId = 'other'
			purchase().userId = context.userId
			purchase().organizationId = context.organizationId
			seed(purchaseUserTransfer, {
				id: 'back',
				purchaseId: context.purchaseId,
				sourceUserId: 'target',
				targetUserId: context.userId,
				transferState: 'VERIFIED',
			})
			await expect(
				transferIncludedProductEntitlements({
					...context,
					transferId: 'back',
					sourceUserId: 'target',
				}),
			).rejects.toThrow('revoked')
		},
	)
	it('documents the pre-existing individual soft-delete-before-status window with no tombstone', async () => {
		await softDeleteEntitlementsForPurchase(context.purchaseId)
		await grantIncludedProductEntitlements(context)
		// No durable refund marker exists yet; fixing the global refund order is
		// separate work. This is a limitation, not a no-resurrection proof.
		expect(active()).toHaveLength(1)
	})
	it('rolls back source revocation if target insertion fails', async () => {
		await grantIncludedProductEntitlements(context)
		fake.insertFailure = new Error('insertion failed')
		await expect(transferIncludedProductEntitlements(target())).rejects.toThrow(
			'insertion failed',
		)
		expect(active().map((row) => row.id)).toEqual([bundleId()])
	})
	it.each([
		'unverified',
		'wrong-target',
		'wrong-source',
		'wrong-purchase',
		'redeemed-seat',
	])('rejects %s transfer', async (variant) => {
		await grantIncludedProductEntitlements(context)
		const transfer = target()
		const row = rows(purchaseUserTransfer)[0]!
		if (variant === 'unverified') row.transferState = 'INITIATED'
		if (variant === 'wrong-target') row.targetUserId = 'other'
		if (variant === 'wrong-source') row.sourceUserId = 'other'
		if (variant === 'wrong-purchase') row.purchaseId = 'other'
		if (variant === 'redeemed-seat') {
			seat()
			rows(coupon)[0]!.organizationId = 'target-org'
			rows(purchases)[1]!.organizationId = 'target-org'
		}
		await expect(transferIncludedProductEntitlements(transfer)).rejects.toThrow(
			'individual transfer',
		)
		expect(active().map((entry) => entry.id)).toEqual([bundleId()])
	})
	it('refund after transfer revokes the target bundle and an old transfer cannot restore it', async () => {
		await grantIncludedProductEntitlements(context)
		const transfer = target()
		await transferIncludedProductEntitlements(transfer)
		purchase().status = 'Refunded'
		await softDeleteEntitlementsForPurchase(context.purchaseId)
		await expect(transferIncludedProductEntitlements(transfer)).rejects.toThrow(
			'learner purchase',
		)
		expect(active()).toEqual([])
	})
})

describe('included product entitlement events for drovr', () => {
	const marketing = () => fake.marketing as InMemorySubscriberMarketingRepository
	const contactOf = (userId: string) => {
		const contact = marketing().createContact({
			userId,
			email: `${userId}@example.test`,
			name: null,
			lifecycle: 'classified',
			isProvisional: false,
			createdAt: '2026-11-01T00:00:00.000Z',
			updatedAt: '2026-11-01T00:00:00.000Z',
		})
		marketing().createProviderIdentity({
			contactId: contact.id,
			provider: 'ai-hero',
			externalId: userId,
			evidence: {
				userId,
				providerIdentity: { provider: 'ai-hero', externalId: userId },
				source: 'ai-hero',
				strength: 'strong',
			},
			createdAt: '2026-11-01T00:00:00.000Z',
			updatedAt: '2026-11-01T00:00:00.000Z',
		})
		return contact.id
	}
	let holders: Record<string, string> = {}
	// [eventType, holder, entitlementId] for every entitlement event recorded.
	const recorded = () =>
		[...marketing().contactEvents.values()]
			.filter((event) => event.eventType.startsWith('entitlement.'))
			.map((event) => [
				event.eventType,
				Object.keys(holders).find((user) => holders[user] === event.contactId),
				(event.domainPayload as { entitlement: { entitlementId: string } })
					.entitlement.entitlementId,
			])
	const transferBack = () => {
		rows(purchaseUserTransfer)[0]!.transferState = 'COMPLETED'
		purchase().userId = context.userId
		purchase().organizationId = context.organizationId
		seed(purchaseUserTransfer, {
			id: 'transfer-back',
			purchaseId: context.purchaseId,
			transferState: 'VERIFIED',
			sourceUserId: 'target',
			targetUserId: context.userId,
		})
		return transferIncludedProductEntitlements({
			...context,
			transferId: 'transfer-back',
			sourceUserId: 'target',
		})
	}
	beforeEach(() => {
		process.env.AIH_ENTITLEMENT_EVENTS_ENABLED = 'on'
		fake.marketing = new InMemorySubscriberMarketingRepository()
		fake.marketingFailure = undefined
		holders = { learner: contactOf('learner'), target: contactOf('target') }
	})
	afterEach(() => {
		delete process.env.AIH_ENTITLEMENT_EVENTS_ENABLED
	})

	it('grant-records-entitlement-granted-once', async () => {
		await grantIncludedProductEntitlements(context)
		await grantIncludedProductEntitlements(context)
		const events = [...marketing().contactEvents.values()]
		expect(events).toHaveLength(1)
		expect(events[0]).toMatchObject({
			contactId: holders.learner,
			eventType: 'entitlement.granted',
			domainPayload: {
				entitlement: {
					entitlementId: bundleId(),
					productId: 'product-ma254',
					viaProductId: 'product-s00zs',
					bundlePolicy: 'c5-includes-crash-course-v1',
				},
			},
		})
	})
	it('transfer-revokes-source-grants-target', async () => {
		await grantIncludedProductEntitlements(context)
		const transfer = target()
		await transferIncludedProductEntitlements(transfer)
		await transferIncludedProductEntitlements(transfer)
		expect(recorded()).toEqual([
			['entitlement.granted', 'learner', bundleId()],
			['entitlement.revoked', 'learner', bundleId()],
			['entitlement.granted', 'target', bundleId('target')],
		])
	})
	it('a transfer back grants the prior owner under an id drovr never revoked', async () => {
		await grantIncludedProductEntitlements(context)
		await transferIncludedProductEntitlements(target())
		await transferBack()
		const regrant = `${bundleId()}:transfer-back`
		expect(recorded()).toEqual([
			['entitlement.granted', 'learner', bundleId()],
			['entitlement.revoked', 'learner', bundleId()],
			['entitlement.granted', 'target', bundleId('target')],
			['entitlement.granted', 'learner', regrant],
			['entitlement.revoked', 'target', bundleId('target')],
		])
		// And the next transfer away ends that grant, not the old one.
		rows(purchaseUserTransfer)[1]!.transferState = 'COMPLETED'
		purchase().userId = 'target'
		purchase().organizationId = 'target-org'
		seed(purchaseUserTransfer, {
			id: 'transfer-again',
			purchaseId: context.purchaseId,
			transferState: 'VERIFIED',
			sourceUserId: context.userId,
			targetUserId: 'target',
		})
		await transferIncludedProductEntitlements({
			...target(),
			transferId: 'transfer-again',
		})
		expect(recorded()).toContainEqual([
			'entitlement.revoked',
			'learner',
			regrant,
		])
	})
	it('a second transfer back still revokes the first restored grant when its live record was missed', async () => {
		await grantIncludedProductEntitlements(context)
		await transferIncludedProductEntitlements(target())
		await transferBack()
		delete process.env.AIH_ENTITLEMENT_EVENTS_ENABLED
		rows(purchaseUserTransfer)[1]!.transferState = 'COMPLETED'
		purchase().userId = 'target'
		purchase().organizationId = 'target-org'
		seed(purchaseUserTransfer, {
			id: 'transfer-again',
			purchaseId: context.purchaseId,
			transferState: 'VERIFIED',
			sourceUserId: context.userId,
			targetUserId: 'target',
		})
		await transferIncludedProductEntitlements({
			...target(),
			transferId: 'transfer-again',
		})
		rows(purchaseUserTransfer)[2]!.transferState = 'COMPLETED'
		purchase().userId = context.userId
		purchase().organizationId = context.organizationId
		seed(purchaseUserTransfer, {
			id: 'transfer-back-again',
			purchaseId: context.purchaseId,
			transferState: 'VERIFIED',
			sourceUserId: 'target',
			targetUserId: context.userId,
		})
		await transferIncludedProductEntitlements({
			...context,
			transferId: 'transfer-back-again',
			sourceUserId: 'target',
		})
		process.env.AIH_ENTITLEMENT_EVENTS_ENABLED = 'on'
		await recordIncludedProductEntitlementEvents({
			purchaseId: context.purchaseId,
		})
		const learner = recorded().filter(([, holder]) => holder === 'learner')
		expect(learner).toContainEqual([
			'entitlement.revoked',
			'learner',
			`${bundleId()}:transfer-back`,
		])
		expect(learner.at(-1)).toEqual([
			'entitlement.granted',
			'learner',
			`${bundleId()}:transfer-back-again`,
		])
	})
	it('revoke-records-entitlement-revoked', async () => {
		await grantIncludedProductEntitlements(context)
		purchase().status = 'Refunded'
		await softDeleteEntitlementsForPurchase(context.purchaseId)
		await recordIncludedProductEntitlementEvents({
			purchaseId: context.purchaseId,
		})
		expect(recorded()).toEqual([
			['entitlement.granted', 'learner', bundleId()],
			['entitlement.revoked', 'learner', bundleId()],
		])
	})
	it('flag-off-records-nothing', async () => {
		delete process.env.AIH_ENTITLEMENT_EVENTS_ENABLED
		await grantIncludedProductEntitlements(context)
		await transferIncludedProductEntitlements(target())
		await expect(
			recordIncludedProductEntitlementEvents({
				purchaseId: context.purchaseId,
			}),
		).resolves.toEqual({ status: 'disabled' })
		expect(active().map((row) => row.id)).toEqual([bundleId('target')])
		expect(marketing().contactEvents.size).toBe(0)
	})
	it('record-failure-never-fails-fulfilment', async () => {
		fake.marketingFailure = new Error('contact log unavailable')
		await expect(grantIncludedProductEntitlements(context)).resolves.toEqual([
			expect.objectContaining({ entitlementId: bundleId() }),
		])
		expect(active().map((row) => row.id)).toEqual([bundleId()])
		expect(fake.log.warn).toHaveBeenCalledWith(
			'included_product.entitlement_events_failed',
			expect.objectContaining({ purchaseId: context.purchaseId }),
		)
		// The next reconcile of the purchase records what this one missed.
		fake.marketingFailure = undefined
		await grantIncludedProductEntitlements(context)
		expect(recorded()).toEqual([['entitlement.granted', 'learner', bundleId()]])
	})
})
