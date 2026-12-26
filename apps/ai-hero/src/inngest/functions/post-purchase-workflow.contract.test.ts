import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
	return {
		contexts: vi.fn(async () => [
			{
				resourceId: 'cohort-test',
				resourceType: 'cohort',
				productType: 'cohort',
			},
		]),
		resource: vi.fn(async (): Promise<unknown> => ({
			id: 'cohort-test',
			type: 'cohort',
			fields: { title: 'Test' },
			resources: [],
		})),
		spend: vi.fn(),
		loadOwnedPlaces: vi.fn(),
		sendAnEmail: vi.fn(),
		findEntitlementType: vi.fn(),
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
			entitlementTypes: {
				findFirst: mocks.findEntitlementType,
			},
		},
	},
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
vi.mock('@/lib/account-credits', () => ({ spendAccountCredits: mocks.spend }))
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
vi.mock('@/lib/personal-organization-service', () => ({
	ensurePersonalOrganizationWithLearnerRole: vi.fn(),
}))
vi.mock('@/lib/owned-places', () => ({
	loadOwnedPlaces: mocks.loadOwnedPlaces,
	reportAlreadyOwnedSale: vi.fn(),
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@coursebuilder/utils/resource-paths', () => ({
	getResourcePath: vi.fn(() => '/workshops/contract'),
}))
vi.mock('@coursebuilder/utils/send-an-email', () => ({
	sendAnEmail: mocks.sendAnEmail,
}))
vi.mock('../config/product-types', () => ({
	ENTITLEMENT_CONFIG: {
		'self-paced': { resourceType: 'workshop' },
		cohort: { resourceType: 'cohort' },
	},
	gatherResourceContexts: mocks.contexts,
	getDiscordRoleId: vi.fn(),
	getResourceData: mocks.resource,
	PRODUCT_TYPE_CONFIG: {
		'self-paced': { logPrefix: 'workshop' },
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

type Handler = (args: {
	event: {
		name: string
		data: {
			purchaseId: string
			checkoutSessionId: string | null
			invoiceId?: string
			productType: 'self-paced' | 'cohort'
			quantity?: number
		}
	}
	step: {
		run: (id: string, callback: () => Promise<unknown>) => Promise<unknown>
		sendEvent: (id: string, event: { name: string; data?: unknown }) => Promise<unknown>
	}
	db: {
		getPurchase: (id: string) => Promise<unknown>
		getProduct: (id: string) => Promise<unknown>
		getUserById: (id: string) => Promise<unknown>
	}
	paymentProvider: {
		options: {
			paymentsAdapter: {
				getCheckoutSession: (id: string) => Promise<unknown>
			}
		}
	}
	runId: string
}) => Promise<unknown>

const handler = (postPurchaseWorkflow as unknown as { handler: Handler })
	.handler
const stopAfterConsumption = new Error('stop after entitlement consumption')

function createRun(results: unknown[]) {
	const adapter = {
		getPurchase: vi.fn(
			async (): Promise<unknown> => ({
				id: 'purchase_contract',
				userId: 'user_contract',
				productId: 'product_ai_coding_crash_course',
				status: 'Valid',
				totalAmount: 99,
				bulkCouponId: null,
				redeemedBulkCouponId: null,
				organizationId: null,
				createdAt: new Date('2026-08-17T00:00:00.000Z'),
			}),
		),
		getProduct: vi.fn(async () => ({
			id: 'product_ai_coding_crash_course',
			name: 'AI Coding Crash Course',
			type: 'self-paced',
			resources: [],
		})),
		getUserById: vi.fn(async () => ({
			id: 'user_contract',
			email: 'learner@example.test',
		})),
	}
	const paymentProvider = {
		options: {
			paymentsAdapter: {
				getCheckoutSession: vi.fn(async () => ({
					id: 'cs_contract',
					metadata: {
						usedEntitlementCouponIds: 'coupon_alumni_credit_200',
					},
				})),
			},
		},
	}
	const step = {
		run: vi.fn(async (id: string, callback: () => Promise<unknown>) => {
			if (id === 'get bulk coupon data') throw stopAfterConsumption
			const result = await callback()
			if (id === 'mark entitlement coupons as used') results.push(result)
			return result
		}),
		sendEvent: vi.fn(
			async (_id: string, _payload: { name: string; data?: unknown }) =>
				undefined,
		),
	}

	return { adapter, paymentProvider, step }
}

const event = {
	name: NEW_PURCHASE_CREATED_EVENT,
	data: {
		purchaseId: 'purchase_contract',
		checkoutSessionId: 'cs_contract',
		productType: 'self-paced' as const,
	},
} as const

describe('post-purchase exclusive-credit consumption contract', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.findEntitlementType.mockResolvedValue({
			id: 'entitlement_type_credit',
			name: 'apply_special_credit',
		})
	})

	async function spend(outcome: { marked: number; alreadyGone: string[] }) {
		mocks.spend.mockResolvedValueOnce(outcome)
		const results: unknown[] = []
		const { adapter, paymentProvider, step } = createRun(results)
		await expect(
			handler({ event, step, db: adapter, paymentProvider, runId: 'run' }),
		).rejects.toBe(stopAfterConsumption)
		return results
	}

	it('spends metadata.usedEntitlementCouponIds on the purchase', async () => {
		expect(await spend({ marked: 1, alreadyGone: [] })).toEqual([
			{ marked: 1, couponIds: ['coupon_alumni_credit_200'] },
		])
		expect(mocks.spend).toHaveBeenCalledWith(expect.anything(), {
			purchase: expect.objectContaining({
				id: 'purchase_contract',
				userId: 'user_contract',
				createdAt: expect.anything(),
			}),
			entitlementTypeId: 'entitlement_type_credit',
			couponIds: ['coupon_alumni_credit_200'],
		})
		expect(mocks.log.warn).not.toHaveBeenCalled()
	})

	it('logs a credit that was gone before the payment, and carries on', async () => {
		await spend({ marked: 0, alreadyGone: ['coupon_alumni_credit_200'] })
		expect(mocks.log.warn.mock.calls).toEqual([
			[
				'checkout.credit.already_gone',
				{
					purchaseId: 'purchase_contract',
					checkoutSessionId: 'cs_contract',
					userId: 'user_contract',
					couponIds: ['coupon_alumni_credit_200'],
				},
			],
		])
	})
})

// Invoke the real shared handler for both fulfillment triggers. The policy's
// authoritative database checks are covered separately, not mocked here as proof.
describe('included-product workflow integration', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.grantIncluded.mockResolvedValue([])
		mocks.grantCore.mockResolvedValue([])
		mocks.findEntitlementType.mockResolvedValue({
			id: 'cohort-access',
			name: 'cohort_content_access',
		})
	})

	it.each([
		{ name: NEW_PURCHASE_CREATED_EVENT, failure: 'none' },
		{ name: FULL_PRICE_COUPON_REDEEMED_EVENT, failure: 'none' },
		{ name: NEW_PURCHASE_CREATED_EVENT, failure: 'bundle' },
		{ name: FULL_PRICE_COUPON_REDEEMED_EVENT, failure: 'bundle' },
		{ name: FULL_PRICE_COUPON_REDEEMED_EVENT, failure: 'enqueue' },
	])(
		'preserves the core grant on $name with $failure failure',
		async ({ name, failure }) => {
			const run = createRun([])
			const redeemed = name === FULL_PRICE_COUPON_REDEEMED_EVENT
			run.adapter.getPurchase.mockResolvedValue({
				id: 'c5-learner',
				userId: 'user_contract',
				productId: 'product-s00zs',
				status: 'Restricted',
				organizationId: 'team-org',
				bulkCouponId: null,
				redeemedBulkCouponId: redeemed ? 'seat-coupon' : null,
			})
			const executed: string[] = []
			run.step.run.mockImplementation(async (id, callback) => {
				executed.push(id)
				if (id === 'get product') return { id: 'product-s00zs', type: 'cohort' }
				if (id === 'get bulk coupon data') return null
				if (id === 'mark entitlement coupons as used') return null
				if (id === 'ensure org membership')
					return {
						organizationId: 'team-org',
						orgMembership: { id: 'team-member' },
					}
				return callback()
			})
			if (failure !== 'none')
				mocks.grantIncluded.mockRejectedValue(new Error('broken bundle'))
			if (failure === 'enqueue')
				run.step.sendEvent.mockImplementation(async (_id, payload) => {
					if (
						payload.name ===
						'commerce/included-product-entitlements-retry-requested'
					)
						throw new Error('transport down')
				})
			await handler({
				event: {
					name,
					data: {
						purchaseId: 'c5-learner',
						checkoutSessionId: null,
						productType: 'cohort',
					},
				},
				step: run.step,
				db: run.adapter,
				paymentProvider: run.paymentProvider,
				runId: 'c5-run',
			})
			expect(run.step.sendEvent).toHaveBeenCalledWith(
				redeemed
					? 'grant seat coupon entitlements after membership'
					: 'grant coupon entitlements for purchase',
				expect.objectContaining({
					data: expect.objectContaining({
						redeemedBulkCouponId: redeemed ? expect.any(String) : null,
					}),
				}),
			)
			if (failure !== 'none') {
				expect(mocks.log.error).toHaveBeenCalledWith(
					'included_product.grant_failed',
					expect.objectContaining({
						status: 'retry_requested',
						purchaseId: 'c5-learner',
					}),
				)
				expect(run.step.sendEvent).toHaveBeenCalledWith(
					'retry included product entitlements',
					expect.objectContaining({
						name: 'commerce/included-product-entitlements-retry-requested',
					}),
				)
			}
			if (failure === 'enqueue')
				expect(mocks.log.error).toHaveBeenCalledWith(
					'included_product.grant_failed',
					expect.objectContaining({ status: 'retry_enqueue_failed' }),
				)
			expect(mocks.grantIncluded).toHaveBeenCalledOnce()
			expect(mocks.grantIncluded).toHaveBeenCalledWith({
				purchaseId: 'c5-learner',
				productId: 'product-s00zs',
				userId: 'user_contract',
				organizationId: 'team-org',
				organizationMembershipId: 'team-member',
			})
			expect(
				executed.indexOf('grant included product entitlements'),
			).toBeGreaterThan(executed.indexOf('ensure org membership'))
			expect(mocks.grantCore.mock.invocationCallOrder[0]).toBeLessThan(
				mocks.grantIncluded.mock.invocationCallOrder[0]!,
			)
			if (!redeemed)
				expect(mocks.grantIncluded.mock.invocationCallOrder[0]).toBeLessThan(
					run.step.sendEvent.mock.invocationCallOrder.at(-1)!,
				)
		},
	)
})

describe('the email to somebody who bought team seats', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	async function mailFor(
		maxUses: number,
		places: { bulk: boolean }[] = [],
		usedCount = 0,
	) {
		mocks.loadOwnedPlaces.mockResolvedValue(places)
		mocks.contexts.mockResolvedValueOnce([
			{
				resourceId: 'course',
				resourceType: 'workshop',
				productType: 'self-paced',
			},
		])
		const now = new Date()
		mocks.resource.mockResolvedValueOnce({
			id: 'course',
			type: 'workshop',
			fields: { title: 'Test', slug: 'test' },
			createdById: 'someone',
			organizationId: 'org',
			createdByOrganizationMembershipId: 'member',
			createdAt: now,
			updatedAt: now,
			deletedAt: now,
			resources: [],
		})
		const run = createRun([])
		run.adapter.getPurchase.mockResolvedValue({
			id: 'purchase_team',
			userId: 'user_contract',
			productId: 'product_ai_coding_crash_course',
			status: 'Valid',
			totalAmount: 299,
			bulkCouponId: 'team',
			redeemedBulkCouponId: null,
		})
		run.step.run.mockImplementation(async (id, callback) => {
			if (id === 'mark entitlement coupons as used') return null
			if (id === 'get bulk coupon') return { id: 'team', maxUses, usedCount }
			return callback()
		})
		await handler({
			event,
			step: run.step,
			db: run.adapter,
			paymentProvider: run.paymentProvider,
			runId: 'run',
		})
		expect(mocks.grantCore).not.toHaveBeenCalled()
		expect(mocks.sendAnEmail.mock.calls.length).toBeLessThan(2)
		return mocks.sendAnEmail.mock.calls[0]?.[0]
	}

	it.each([
		['nobody has a place yet', [], false],
		['they only bought seats for others before', [{ bulk: true }], false],
		['they have a place of their own', [{ bulk: false }], true],
	])('offers one seat to the buyer: %s', async (_, places, buyerHasPlace) => {
		expect(await mailFor(1, places)).toMatchObject({
			Subject: 'Your team seat for Test',
			componentProps: {
				quantity: 1,
				buyerHasPlace,
				inviteUrl: 'https://www.aihero.dev?code=team',
			},
		})
	})

	it('does not offer a seat that is already claimed', async () => {
		expect(await mailFor(1, [{ bulk: false }], 1)).toBeUndefined()
	})

	it('is unchanged for more seats', async () => {
		const mail = await mailFor(5, [], 1)
		expect(mail.Subject).toBe('Welcome to Test!')
		expect(mail.componentProps).not.toHaveProperty('buyerHasPlace')
		expect(mocks.loadOwnedPlaces).not.toHaveBeenCalled()
	})
})
