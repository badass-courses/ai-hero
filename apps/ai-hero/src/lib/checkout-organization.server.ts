import 'server-only'

import { isTeamPurchaseManagerRole } from './team-roles'

async function hasActiveCheckoutRole(userId: string, organizationId: string) {
	const { db } = await import('@/db')
	const membership = await db.query.organizationMemberships.findFirst({
		where: (member, { and, eq }) =>
			and(eq(member.organizationId, organizationId), eq(member.userId, userId)),
		with: { organizationMembershipRoles: { with: { role: true } } },
	})
	return Boolean(
		membership?.userId === userId &&
			membership.organizationId === organizationId &&
			membership.organizationMembershipRoles.some(
				({ active, deletedAt, role }) =>
					active &&
					!deletedAt &&
					role?.active &&
					!role.deletedAt &&
					role.organizationId === organizationId &&
					isTeamPurchaseManagerRole(role.name),
			),
	)
}

/**
 * Keep a requested checkout organization only for an active owner or billing
 * admin. Undefined leaves personal organization provisioning to fulfillment.
 *
 * @param userId - The verified buyer, never a caller-supplied identity.
 * @param requestedOrgId - The untrusted organization selection.
 * @returns The authorized organization ID, or undefined for personal checkout.
 * @example await resolveCheckoutOrganization(user.id, selectedOrganizationId)
 */
export async function resolveCheckoutOrganization(
	userId: string | undefined | null,
	requestedOrgId: string | undefined | null,
	checkRole = hasActiveCheckoutRole,
): Promise<string | undefined> {
	if (!userId || !requestedOrgId) return undefined
	return (await checkRole(userId, requestedOrgId)) ? requestedOrgId : undefined
}

type PersistedPurchase = {
	id: string
	userId?: string | null
	organizationId?: string | null
	merchantSessionId?: string | null
	redeemedBulkCouponId?: string | null
	fields?: Record<string, unknown> | null
}

/**
 * Resolve the org for fulfillment using a persisted purchase, not checkout
 * metadata. Only the original seat coupon or internally recorded invoice can
 * authorize a purchase holder who is not already a manager.
 *
 * @param userId - The current purchase holder.
 * @param purchase - The server-loaded purchase being fulfilled.
 * @returns The authorized organization or undefined for personal fulfillment.
 * @example await resolvePurchaseOrganization(user.id, persistedPurchase)
 */
export async function resolvePurchaseOrganization(
	userId: string,
	purchase: PersistedPurchase,
): Promise<string | undefined> {
	const { id, fields, organizationId, merchantSessionId, redeemedBulkCouponId } = purchase
	if (!organizationId || purchase.userId !== userId) return undefined

	if (redeemedBulkCouponId) {
		const { db } = await import('@/db')
		const coupon = await db.query.coupon.findFirst({
			where: (row, { eq }) => eq(row.id, redeemedBulkCouponId),
		})
		if (coupon?.id === redeemedBulkCouponId && coupon.organizationId === organizationId) {
			return organizationId
		}
	}

	const invoiceId = fields?.invoiceId
	if (
		fields && typeof invoiceId === 'string' && invoiceId.startsWith('in_') &&
		id === `early_${invoiceId}` && fields.earlyAccess === true &&
		fields.grantRef === id && fields.paymentStatusAtGrant === 'unpaid' &&
		merchantSessionId
	) {
		const { db } = await import('@/db')
		const session = await db.query.merchantSession.findFirst({
			where: (row, { eq }) => eq(row.id, merchantSessionId),
		})
		if (
			session?.id === merchantSessionId && session.identifier === invoiceId &&
			session.organizationId === organizationId
		) {
			const merchant = await db.query.merchantAccount.findFirst({
				where: (row, { eq }) => eq(row.id, session.merchantAccountId),
			})
			if (merchant?.id === session.merchantAccountId && merchant.label === 'stripe') {
				return organizationId
			}
		}
	}

	return resolveCheckoutOrganization(userId, organizationId)
}
