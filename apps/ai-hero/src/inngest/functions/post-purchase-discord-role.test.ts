import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	existing: vi.fn(),
	create: vi.fn(),
	sendEvent: vi.fn(),
}))
vi.mock('@/db', () => ({
	db: { query: { entitlements: { findFirst: mocks.existing } } },
}))
vi.mock('@/server/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('./discord/add-discord-role-workflow', () => ({
	USER_ADDED_TO_COHORT_EVENT: 'cohort/user-added',
	USER_ADDED_TO_WORKSHOP_EVENT: 'workshop/user-added',
}))
vi.mock('../config/product-types', () => ({
	PRODUCT_TYPE_CONFIG: { 'self-paced': { createEntitlement: mocks.create } },
}))
vi.mock('../inngest.server', () => ({
	inngest: {
		createFunction: (_config: unknown, _trigger: unknown, handler: unknown) =>
			handler,
	},
}))

import { postPurchaseDiscordRole } from './post-purchase-discord-role'

const run = () =>
	(postPurchaseDiscordRole as unknown as (input: unknown) => Promise<unknown>)({
		event: {
			data: {
				purchaseId: 'p1',
				userId: 'u1',
				organizationId: 'org',
				organizationMembershipId: 'member',
				resourceId: 'course',
				resourceType: 'workshop',
				resourceProductType: 'self-paced',
				resourceDataId: 'course',
				discordRoleId: 'role',
				discordRoleEntitlementTypeId: 'type',
			},
		},
		step: {
			run: (_name: string, work: () => unknown) => work(),
			sendEvent: mocks.sendEvent,
		},
	})

describe('the Discord role a purchase gives', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('is recorded once, however often it is asked for', async () => {
		mocks.existing.mockResolvedValueOnce(undefined)
		await run()
		expect(mocks.create).toHaveBeenCalledTimes(1)
		mocks.existing.mockResolvedValueOnce({ id: 'already' })
		await run()
		expect(mocks.create).toHaveBeenCalledTimes(1)
	})
})
