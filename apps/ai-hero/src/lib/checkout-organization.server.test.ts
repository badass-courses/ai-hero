import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findFirst, findCoupon, findSession, findMerchant } = vi.hoisted(() => ({
	findFirst: vi.fn(),
	findCoupon: vi.fn(),
	findSession: vi.fn(),
	findMerchant: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/db', () => ({ db: { query: {
	organizationMemberships: { findFirst },
	coupon: { findFirst: findCoupon },
	merchantSession: { findFirst: findSession },
	merchantAccount: { findFirst: findMerchant },
} } }))

import { resolveCheckoutOrganization, resolvePurchaseOrganization } from './checkout-organization.server'

const org = 'selected-org'
const buyer = 'buyer'
const activeRole = { name: 'owner', active: true, deletedAt: null, organizationId: org }

function membership(
	role = activeRole,
	assignment = { active: true, deletedAt: null as Date | null },
) {
	return {
		userId: buyer,
		organizationId: org,
		organizationMembershipRoles: [{ ...assignment, role }],
	}
}

describe('checkout organization selection', () => {
	beforeEach(() => findFirst.mockReset())

	it.each(['owner', 'billing_admin'])('keeps an active %s selection', async (name) => {
		findFirst.mockResolvedValue(membership({ ...activeRole, name }))
		await expect(resolveCheckoutOrganization(buyer, org)).resolves.toBe(org)
	})

	it('does not look up anonymous or omitted selections', async () => {
		await expect(resolveCheckoutOrganization(null, org)).resolves.toBeUndefined()
		await expect(resolveCheckoutOrganization(buyer, null)).resolves.toBeUndefined()
		expect(findFirst).not.toHaveBeenCalled()
	})

	it.each([
		['not a member', null],
		['different user', { ...membership(), userId: 'other-buyer' }],
		['different org', { ...membership(), organizationId: 'other-org' }],
		['learner', membership({ ...activeRole, name: 'learner' })],
		['foreign role', membership({ ...activeRole, organizationId: 'other-org' })],
		['inactive role', membership({ ...activeRole, active: false })],
		['deleted assignment', membership(activeRole, { active: true, deletedAt: new Date() })],
		['inactive assignment', membership(activeRole, { active: false, deletedAt: null })],
	])('falls back for %s', async (_case, row) => {
		findFirst.mockResolvedValue(row)
		await expect(resolveCheckoutOrganization(buyer, org)).resolves.toBeUndefined()
	})
})

describe('purchase organization provenance', () => {
	const purchase = { id: 'purchase', userId: buyer, organizationId: org }
	const invoice = {
		...purchase,
		id: 'early_in_test',
		merchantSessionId: 'invoice-session',
		fields: {
			earlyAccess: true, invoiceId: 'in_test', grantRef: 'early_in_test',
			paymentStatusAtGrant: 'unpaid',
		},
	}
	const session = { id: 'invoice-session', identifier: 'in_test', organizationId: org, merchantAccountId: 'stripe-account' }

	beforeEach(() => {
		vi.resetAllMocks()
		findSession.mockResolvedValue(session)
		findMerchant.mockResolvedValue({ id: 'stripe-account', label: 'stripe' })
	})

	it('does not trust the org on an ordinary purchase', async () => {
		await expect(resolvePurchaseOrganization(buyer, purchase)).resolves.toBeUndefined()
		expect(findCoupon).not.toHaveBeenCalled()
		expect(findSession).not.toHaveBeenCalled()
	})

	it('keeps an authorized manager org on an ordinary purchase', async () => {
		findFirst.mockResolvedValue(membership())
		await expect(resolvePurchaseOrganization(buyer, purchase)).resolves.toBe(org)
	})

	it('keeps the validated seat org and rejects a mismatched org', async () => {
		const seat = { ...purchase, redeemedBulkCouponId: 'team-coupon' }
		findCoupon.mockResolvedValue({ id: 'team-coupon', organizationId: org })
		await expect(resolvePurchaseOrganization(buyer, seat)).resolves.toBe(org)
		await expect(resolvePurchaseOrganization(buyer, { ...seat, organizationId: 'wrong' })).resolves.toBeUndefined()
	})

	it('preserves invoice access only when the internal grant and merchant session agree', async () => {
		await expect(resolvePurchaseOrganization(buyer, invoice)).resolves.toBe(org)
		findSession.mockResolvedValue({ ...session, identifier: 'cs_regular' })
		await expect(resolvePurchaseOrganization(buyer, invoice)).resolves.toBeUndefined()
		findSession.mockResolvedValue({ ...session, organizationId: 'wrong' })
		await expect(resolvePurchaseOrganization(buyer, invoice)).resolves.toBeUndefined()
	})

	it('rejects invoice-like metadata on a regular purchase and stale owner on replay', async () => {
		await expect(resolvePurchaseOrganization(buyer, { ...invoice, id: 'purchase' })).resolves.toBeUndefined()
		await expect(resolvePurchaseOrganization('former-owner', invoice)).resolves.toBeUndefined()
		expect(findSession).not.toHaveBeenCalled()
	})
})
