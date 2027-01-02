import { describe, expect, it } from 'vitest'

import {
	consentStillBound,
	isMissingTableError,
	isPurchaseInitEventId,
	PURCHASE_CONSENT_RECEIVER_PROVED,
	selectPurchaseEvidence,
	toProfileConsent,
	type PurchaseRow,
} from './contact-consent'

const row = (overrides: Partial<PurchaseRow>): PurchaseRow => ({
	id: 'p1',
	userId: 'u1',
	productId: 'product-s00zs',
	status: 'Valid',
	createdAt: '2026-11-04T10:00:00.000Z',
	bulkCouponId: null,
	redeemedBulkCouponId: null,
	...overrides,
})
const contact = { userId: 'u1', email: 'Ada@Example.test ' }
const user = { id: 'u1', email: 'ada@example.test' }

describe('purchase evidence (bound, verified, never an unrelated purchase)', () => {
	it('takes the earliest valid own purchase, bound to the same address', () => {
		expect(
			selectPurchaseEvidence({
				contact,
				user,
				purchases: [
					row({ id: 'late', createdAt: '2026-11-20T00:00:00.000Z' }),
					row({ id: 'early', status: 'Restricted', productId: 'product-ma254' }),
					row({ id: 'refunded', status: 'Refunded', createdAt: '2026-01-01T00:00:00.000Z' }),
				],
				bulkParents: [],
			}),
		).toEqual({
			source: 'purchase',
			productId: 'product-ma254',
			purchaseId: 'early',
			purchasedAt: '2026-11-04T10:00:00.000Z',
			userId: 'u1',
			email: 'ada@example.test',
		})
	})

	it.each([
		['no linked user', { userId: null, email: 'ada@example.test' }, user, 'no-linked-user'],
		['another user', contact, { id: 'u2', email: 'ada@example.test' }, 'no-linked-user'],
		['another address', contact, { id: 'u1', email: 'bob@example.test' }, 'address-mismatch'],
	] as const)('refuses %s', (_, c, u, refusal) => {
		expect(
			selectPurchaseEvidence({
				contact: c,
				user: u,
				purchases: [row({})],
				bulkParents: [],
			}),
		).toEqual({ refusal })
	})

	it('ignores purchases of another user and reversed purchases', () => {
		expect(
			selectPurchaseEvidence({
				contact,
				user,
				purchases: [
					row({ userId: 'u2' }),
					row({ id: 'r', status: 'Refunded' }),
					row({ id: 'd', status: 'Disputed' }),
				],
				bulkParents: [],
			}),
		).toEqual({ refusal: 'no-verified-purchase' })
	})

	it('accepts a seat claim only with its own valid bulk purchase for the same product', () => {
		const claim = row({ id: 'claim', redeemedBulkCouponId: 'coupon-1' })
		const parent = row({ id: 'bulk', userId: 'boss', bulkCouponId: 'coupon-1' })
		expect(
			selectPurchaseEvidence({ contact, user, purchases: [claim], bulkParents: [parent] }),
		).toEqual({
			source: 'seat-claim',
			productId: 'product-s00zs',
			purchaseId: 'claim',
			bulkPurchaseId: 'bulk',
			purchasedAt: '2026-11-04T10:00:00.000Z',
			userId: 'u1',
			email: 'ada@example.test',
		})
		for (const bad of [
			row({ id: 'bulk', bulkCouponId: 'coupon-1', status: 'Refunded' }),
			row({ id: 'bulk', bulkCouponId: 'coupon-2' }),
			row({ id: 'bulk', bulkCouponId: 'coupon-1', productId: 'product-ma254' }),
		])
			expect(
				selectPurchaseEvidence({ contact, user, purchases: [claim], bulkParents: [bad] }),
			).toEqual({ refusal: 'seat-claim-unverified' })
		expect(
			selectPurchaseEvidence({
				contact,
				user,
				purchases: [{ ...claim, status: 'Refunded' }],
				bulkParents: [parent],
			}),
		).toEqual({ refusal: 'seat-claim-unverified' })
	})

	it('a valid own purchase wins over a seat claim', () => {
		const evidence = selectPurchaseEvidence({
			contact,
			user,
			purchases: [
				row({ id: 'claim', redeemedBulkCouponId: 'coupon-1', createdAt: '2026-01-01T00:00:00.000Z' }),
				row({ id: 'own' }),
			],
			bulkParents: [row({ id: 'bulk', userId: 'boss', bulkCouponId: 'coupon-1' })],
		})
		expect(evidence).toMatchObject({ source: 'purchase', purchaseId: 'own' })
	})
})

describe('purchase-basis helpers', () => {
	it('recognizes only purchase-mode init states', () => {
		expect(isPurchaseInitEventId('stale-state-init:3n3ql6tzzof5s:purchase')).toBe(true)
		expect(isPurchaseInitEventId('stale-state-init:3n3ql6tzzof5s:kit-only')).toBe(false)
		expect(isPurchaseInitEventId('evt-purchase')).toBe(false)
		expect(isPurchaseInitEventId(undefined)).toBe(false)
	})

	it('keeps purchase release off: no env value can prove the receiver', () => {
		expect(PURCHASE_CONSENT_RECEIVER_PROVED).toBe(false)
	})

	it('a consent row stays bound only to the same user and address', () => {
		const record = { userId: 'u1', email: 'ada@example.test' }
		expect(consentStillBound(record, { userId: 'u1', email: ' Ada@Example.test' })).toBe(true)
		expect(consentStillBound(record, { userId: 'u2', email: 'ada@example.test' })).toBe(false)
		expect(consentStillBound(record, { userId: 'u1', email: 'bob@example.test' })).toBe(false)
		expect(consentStillBound(record, { userId: null, email: 'ada@example.test' })).toBe(false)
		expect(consentStillBound(record, { userId: 'u1', email: null })).toBe(false)
	})

	it('recognizes a missing table, directly or as a driver cause', () => {
		expect(isMissingTableError({ errno: 1146 })).toBe(true)
		expect(isMissingTableError({ cause: { errno: 1146 } })).toBe(true)
		expect(isMissingTableError({ errno: 1062 })).toBe(false)
		expect(isMissingTableError(null)).toBe(false)
	})

	it('sends drovr the basis and provenance, not the bound user or address', () => {
		expect(
			toProfileConsent({
				source: 'seat-claim',
				productId: 'product-s00zs',
				purchaseId: 'claim',
				bulkPurchaseId: 'bulk',
				purchasedAt: '2026-11-04T10:00:00.000Z',
				userId: 'u1',
				email: 'ada@example.test',
			}),
		).toEqual({
			basis: 'purchase',
			source: 'seat-claim',
			productId: 'product-s00zs',
			purchaseId: 'claim',
			purchasedAt: '2026-11-04T10:00:00.000Z',
		})
	})
})
