import { decodeGA4Identity } from '@/utils/ga4-identity'
import { buildCheckoutAttribution } from '@coursebuilder/commerce/checkout-attribution'
import { parseAttributionSnapshotPayload } from '@coursebuilder/core/schemas/attribution-snapshot'
import { describe, expect, it } from 'vitest'

import {
	buildGA4PurchasePayload,
	resolvePurchaseGA4ClientId,
} from './ga4-purchase-fields'

describe('buildGA4PurchasePayload', () => {
	const SESSION = 1_766_300_000
	const build = (sessionId: string | undefined, ageSeconds: number) =>
		buildGA4PurchasePayload({
			identity: { clientId: '123.456', sessionId },
			userId: 'user-1',
			purchaseId: 'purchase-1',
			totalAmount: 199,
			product: { id: 'product-1', name: 'Test Course' },
			now: new Date((SESSION + ageSeconds) * 1000),
		})

	it('joins the purchase to the browser session', () => {
		expect(build(String(SESSION), 3600)).toEqual({
			client_id: '123.456',
			user_id: 'user-1',
			events: [
				{
					name: 'purchase',
					params: {
						session_id: String(SESSION),
						engagement_time_msec: 100,
						transaction_id: 'purchase-1',
						value: 199,
						currency: 'USD',
						items: [
							{
								item_id: 'product-1',
								item_name: 'Test Course',
								price: 199,
								quantity: 1,
							},
						],
					},
				},
			],
		})
	})

	it('drops a session GA4 can no longer join, and copes with none', () => {
		const day = 24 * 60 * 60
		expect(build(String(SESSION), day).events[0]!.params).toHaveProperty(
			'session_id',
		)
		for (const payload of [build(String(SESSION), day + 1), build(undefined, 0)]) {
			expect(payload.client_id).toBe('123.456')
			expect(payload.events[0]!.params).not.toHaveProperty('session_id')
		}
	})
})

describe('GA4 identity through Course Builder checkout', () => {
	const GA = 'S.1766300000.123.456'
	const identity = { clientId: '123.456', sessionId: '1766300000' }

	it('reaches purchase.fields with its session', () => {
		const metadata = buildCheckoutAttribution({
			firstTouch: { ga_client_id: GA, captured_at: '2026-12-21T12:00:00.000Z' },
		})
		const fields = {
			attribution: parseAttributionSnapshotPayload(metadata.attributionSnapshot),
		}
		expect(decodeGA4Identity(resolvePurchaseGA4ClientId(fields))).toEqual(
			identity,
		)
	})

	it('survives in flat metadata when a long snapshot sheds it', () => {
		const long = 'x'.repeat(120)
		const metadata = buildCheckoutAttribution({
			firstTouch: {
				ga_client_id: GA,
				captured_at: '2026-12-21T12:00:00.000Z',
				utm_campaign: long,
				utm_content: long,
				utm_term: long,
			},
		})
		expect(metadata.attributionSnapshot!.length).toBeLessThanOrEqual(500)
		expect(metadata.attributionSnapshot).not.toContain(GA)
		expect(decodeGA4Identity(metadata.gaClientId)).toEqual(identity)
	})
})

describe('resolvePurchaseGA4ClientId', () => {
	it('uses the nested attribution GA client ID first', () => {
		expect(
			resolvePurchaseGA4ClientId({
				attribution: { ga: { clientId: 'nested.123' } },
				gaClientId: 'legacy.456',
			}),
		).toBe('nested.123')
	})

	it('falls back to the legacy purchase field', () => {
		expect(resolvePurchaseGA4ClientId({ gaClientId: 'legacy.456' })).toBe(
			'legacy.456',
		)
	})

	it('keeps missing GA client ID behavior unchanged', () => {
		expect(resolvePurchaseGA4ClientId({ attribution: { ga: {} } })).toBe(
			undefined,
		)
	})
})
