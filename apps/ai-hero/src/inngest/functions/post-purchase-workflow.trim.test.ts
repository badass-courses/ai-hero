import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
	const state = { consumed: false }
	const updateWhere = vi.fn(async () => {
		if (state.consumed) return { rowsAffected: 0 }
		state.consumed = true
		return { rowsAffected: 1 }
	})
	const updateSet = vi.fn(() => ({ where: updateWhere }))
	const update = vi.fn(() => ({ set: updateSet }))

	return {
		state,
		update,
		updateSet,
		updateWhere,
		findEntitlementType: vi.fn(),
		findMembership: vi.fn(),
		findCoupon: vi.fn(),
		reportOwned: vi.fn(async () => ({ reported: false })),
		ensurePersonalOrg: vi.fn(async () => ({
			organization: { id: 'personal_trim' },
			membership: { id: 'personal_member' },
		})),
		verify: vi.fn(async (..._args: unknown[]) => ({ failures: [] })),
		countCohorts: vi.fn(async (_userId: string): Promise<number> => 0),
		grantIncluded: vi.fn(async () => []),
		grantCore: vi.fn(async () => []),
		log: {
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			flush: vi.fn(),
		},
	}
})

vi.mock('@/config', () => ({ default: {} }))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {},
	db: {
		query: {
			organizationMemberships: { findFirst: mocks.findMembership },
			coupon: { findFirst: mocks.findCoupon },
			entitlementTypes: {
				findFirst: mocks.findEntitlementType,
			},
		},
		update: mocks.update,
	},
}))
vi.mock('@/lib/buy-path/verify-purchase', () => ({
	verifyPurchase: mocks.verify,
}))
vi.mock('@/lib/legend-cohort-count', () => ({
	countActiveDistinctCohortPurchasesForUser: mocks.countCohorts,
	shouldSendLegendEvent: (count: number | undefined) =>
		count === undefined || count >= 3,
}))
vi.mock('@/emails/live-office-hours-invitation', () => ({
	default: vi.fn(),
	generateICSAttachments: vi.fn(),
}))
vi.mock('@/emails/welcome-archive-email', () => ({ default: vi.fn() }))
vi.mock('@/emails/welcome-cohort-email-team', () => ({ default: vi.fn() }))
vi.mock('@/emails/welcome-workshop-email-team', () => ({ default: vi.fn() }))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://www.aihero.dev' },
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: vi.fn(
			(_config: unknown, _trigger: unknown, handler: unknown) => ({ handler }),
		),
	},
}))
vi.mock('@/lib/archive-products', () => ({
	ARCHIVE_PRODUCT_TYPE: 'cohort-archive',
	ensureArchiveEntitlementContext: vi.fn(),
	getArchiveProductPolicy: vi.fn(),
	persistArchivePolicySnapshot: vi.fn(),
	reconcileArchivePurchaseEntitlements: vi.fn(),
}))
vi.mock('@/lib/entitlements', () => ({
	EntitlementSourceType: { COUPON: 'COUPON' },
}))
vi.mock('@/lib/entitlements-query', () => ({
	createResourceEntitlements: mocks.grantCore,
}))
vi.mock('@/lib/included-product-entitlements', () => ({
	grantIncludedProductEntitlements: mocks.grantIncluded,
	hasIncludedProductEntitlements: (productId: string) =>
		productId === 'product-s00zs',
}))
vi.mock('@coursebuilder/organizations', () => ({
	createPersonalOrganizationService: () => ({
		ensurePersonalOrganizationWithLearnerRole: mocks.ensurePersonalOrg,
	}),
}))
vi.mock('@/lib/owned-places', () => ({
	reportAlreadyOwnedSale: mocks.reportOwned,
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@coursebuilder/utils/resource-paths', () => ({
	getResourcePath: vi.fn(() => '/workshops/contract'),
}))
vi.mock('@coursebuilder/utils/send-an-email', () => ({
	sendAnEmail: vi.fn(),
}))
vi.mock('../config/product-types', () => ({
	ENTITLEMENT_CONFIG: {
		'self-paced': { resourceType: 'workshop' },
		cohort: { resourceType: 'cohort' },
	},
	gatherResourceContexts: vi.fn(async () => [
		{
			resourceId: 'cohort-test',
			resourceType: 'cohort',
			productType: 'cohort',
		},
	]),
	getDiscordRoleId: vi.fn(),
	getResourceData: vi.fn(async () => ({
		id: 'cohort-test',
		type: 'cohort',
		fields: { title: 'Test' },
		resources: [],
	})),
	PRODUCT_TYPE_CONFIG: {
		cohort: {
			logPrefix: 'cohort',
			contentAccess: 'cohort_content_access',
			discordRole: 'cohort_discord_role',
		},
	},
	ProductType: {},
}))
vi.mock('../events/grant-coupon-entitlements-for-purchase', () => ({
	GRANT_COUPON_ENTITLEMENTS_FOR_PURCHASE_EVENT:
		'commerce/grant-coupon-entitlements-for-purchase',
}))
vi.mock('../events/grant-legend-discord-role', () => ({
	GRANT_LEGEND_DISCORD_ROLE_EVENT: 'discord/grant-legend-role',
}))
vi.mock('../events/post-purchase-async', () => ({
	POST_PURCHASE_DISCORD_ROLE_REQUESTED_EVENT:
		'post-purchase/discord-role-requested',
	POST_PURCHASE_WELCOME_EMAIL_REQUESTED_EVENT:
		'post-purchase/welcome-email-requested',
}))

import {
	FULL_PRICE_COUPON_REDEEMED_EVENT,
	NEW_PURCHASE_CREATED_EVENT,
} from '@coursebuilder/core/events/commerce'

import { postPurchaseWorkflow } from './post-purchase-workflow'

type Step = {
	run: ReturnType<typeof vi.fn<any[], any>>
	sendEvent: ReturnType<typeof vi.fn<any[], any>>
	sleep: ReturnType<typeof vi.fn<any[], any>>
}
type Handler = (args: Record<string, unknown>) => Promise<unknown>

const handler = (postPurchaseWorkflow as unknown as { handler: Handler })
	.handler

async function run(opts: {
	productType: 'cohort' | 'self-paced'
	checkoutSessionId: string | null
	cohortCount?: number
	countFails?: boolean
	verifyFails?: boolean
	status?: string
	manager?: 'owner' | 'billing_admin'
	seat?: boolean
}) {
	const redeemedCoupon = opts.seat ? { id: 'seat-coupon', organizationId: 'org_trim' } : null
	mocks.findCoupon.mockResolvedValue(redeemedCoupon)
	mocks.findMembership.mockResolvedValue(opts.manager ? {
		userId: 'user_trim', organizationId: 'org_trim',
		organizationMembershipRoles: [{ active: true, deletedAt: null, role: {
			name: opts.manager, organizationId: 'org_trim', active: true, deletedAt: null,
		} }],
	} : undefined)
	const adapter = {
		getPurchase: vi.fn(async () => ({
			id: 'purchase_trim',
			userId: 'user_trim',
			productId: 'product_trim',
			status: opts.status ?? 'Valid',
			totalAmount: 99,
			bulkCouponId: null,
			redeemedBulkCouponId: redeemedCoupon?.id ?? null,
			organizationId: 'org_trim',
			createdAt: new Date('2026-08-17T00:00:00.000Z'),
		})),
		getProduct: vi.fn(async () => ({
			id: 'product_trim',
			name: 'Trim',
			type: opts.productType,
			resources: [],
		})),
		getUserById: vi.fn(async () => ({ id: 'user_trim', email: 'a@b.test' })),
		getCouponWithBulkPurchases: vi.fn(async () => ({
			...redeemedCoupon,
			bulkPurchases: [{ id: 'team-purchase', userId: 'seat-purchaser' }],
		})),
		addMemberToOrganization: vi.fn(async () => ({ id: 'member_trim' })),
		addRoleForMember: vi.fn(async () => undefined),
	}
	if (opts.countFails) mocks.countCohorts.mockRejectedValue(new Error('db'))
	else mocks.countCohorts.mockResolvedValue(opts.cohortCount ?? 0)
	if (opts.verifyFails) mocks.verify.mockRejectedValue(new Error('read'))
	const executed: string[] = []
	const step: Step = {
		run: vi.fn(async (id: string, cb: () => Promise<unknown>) => {
			executed.push(id)
			if (id === 'mark entitlement coupons as used') return null
			return cb()
		}),
		sendEvent: vi.fn(async () => undefined),
		sleep: vi.fn(async () => undefined),
	}
	await handler({
		event: {
			name: opts.seat ? FULL_PRICE_COUPON_REDEEMED_EVENT : NEW_PURCHASE_CREATED_EVENT,
			data: {
				purchaseId: 'purchase_trim',
				checkoutSessionId: opts.checkoutSessionId,
				productType: opts.productType,
			},
		},
		step,
		db: adapter,
		paymentProvider: {
			options: {
				paymentsAdapter: { getCheckoutSession: vi.fn(async () => ({})) },
			},
		},
		runId: 'run_trim',
	})
	const legendSent = step.sendEvent.mock.calls.some(
		([id]) => id === 'grant legend discord role',
	)
	return { step, executed, legendSent, adapter }
}

describe('ordinary post-purchase organization fulfillment', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.findEntitlementType.mockResolvedValue({ id: 't', name: 'n' })
	})

	it('does not add a learner to an unrelated organization on a persisted purchase', async () => {
		const { adapter } = await run({ productType: 'cohort', checkoutSessionId: null })
		expect(adapter.addMemberToOrganization).not.toHaveBeenCalled()
		expect(adapter.addRoleForMember).not.toHaveBeenCalled()
		expect(mocks.ensurePersonalOrg).toHaveBeenCalledWith(expect.objectContaining({ id: 'user_trim' }))
	})

	it('keeps the validated seat org and original purchaser as inviter', async () => {
		const { adapter, step } = await run({
			productType: 'cohort', checkoutSessionId: null, seat: true,
		})
		expect(adapter.addMemberToOrganization).toHaveBeenCalledWith({
			organizationId: 'org_trim', userId: 'user_trim', invitedById: 'seat-purchaser',
		})
		expect(mocks.ensurePersonalOrg).not.toHaveBeenCalled()
		expect(step.sendEvent).toHaveBeenCalledWith(
			'grant seat coupon entitlements after membership', expect.anything(),
		)
	})

	it.each(['owner', 'billing_admin'] as const)('keeps the selected org for an active %s', async (manager) => {
		const { adapter } = await run({ productType: 'cohort', checkoutSessionId: null, manager })
		expect(adapter.addMemberToOrganization).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: 'org_trim', userId: 'user_trim' }),
		)
		expect(mocks.ensurePersonalOrg).not.toHaveBeenCalled()
	})
})

describe('post-purchase verify readback', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.findEntitlementType.mockResolvedValue({ id: 't', name: 'n' })
	})

	it('verifies without a sleep or verify step, with the same arguments', async () => {
		const { step, executed } = await run({
			productType: 'self-paced',
			checkoutSessionId: 'cs_test_a1b2c3',
		})
		expect(step.sleep).not.toHaveBeenCalled()
		expect(executed).not.toContain('verify buy path persisted invariants')
		expect(mocks.verify).toHaveBeenCalledTimes(1)
		expect(mocks.verify).toHaveBeenCalledWith(
			{
				buyPathId: 'cs_test_a1b2c3',
				purchaseId: 'purchase_trim',
				productId: 'product_trim',
				userId: 'user_trim',
			},
			1,
		)
	})

	it('asks once whether the buyer already had the product', async () => {
		await run({ productType: 'self-paced', checkoutSessionId: 'cs_test_a1b2c3' })
		expect(mocks.reportOwned).toHaveBeenCalledOnce()
		expect(mocks.reportOwned).toHaveBeenCalledWith({
			purchase: expect.objectContaining({ id: 'purchase_trim' }),
			productType: 'self-paced',
			checkoutSessionId: 'cs_test_a1b2c3',
		})
	})

	it('does not verify for non-checkout purchases', async () => {
		await run({ productType: 'self-paced', checkoutSessionId: null })
		expect(mocks.verify).not.toHaveBeenCalled()
	})

	it('swallows a failing readback instead of failing the workflow', async () => {
		await expect(
			run({
				productType: 'self-paced',
				checkoutSessionId: 'cs_test_a1b2c3',
				verifyFails: true,
			}),
		).resolves.toBeDefined()
		expect(mocks.verify).toHaveBeenCalledTimes(1)
	})
})

describe('post-purchase legend event', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.findEntitlementType.mockResolvedValue({ id: 't', name: 'n' })
	})

	it.each([
		{ cohortCount: 0, sent: false },
		{ cohortCount: 2, sent: false },
		{ cohortCount: 3, sent: true },
		{ cohortCount: 5, sent: true },
	])('cohort with $cohortCount active cohorts sends: $sent', async (c) => {
		const { legendSent } = await run({
			productType: 'cohort',
			checkoutSessionId: null,
			cohortCount: c.cohortCount,
		})
		expect(legendSent).toBe(c.sent)
		expect(mocks.countCohorts).toHaveBeenCalledWith('user_trim')
	})

	it('keeps sending when the count is unavailable', async () => {
		const { legendSent } = await run({
			productType: 'cohort',
			checkoutSessionId: null,
			countFails: true,
		})
		expect(legendSent).toBe(true)
	})

	it('never counts or sends for non-cohort purchases', async () => {
		const { legendSent } = await run({
			productType: 'self-paced',
			checkoutSessionId: null,
			cohortCount: 9,
		})
		expect(legendSent).toBe(false)
		expect(mocks.countCohorts).not.toHaveBeenCalled()
	})
})
