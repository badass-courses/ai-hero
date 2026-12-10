import { describe, expect, it, vi } from 'vitest'

import type {
	DrovrDeliveryOutcome,
	DrovrShadowEvent,
} from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import {
	pacedPurchaseReplay,
	parsePurchaseReplayArgs,
} from './paced-purchase-replay'

const at = '2026-08-01T01:00:00.000Z'
const event = (id: number): DrovrShadowEvent => ({
	tenantId: 'org-aihero',
	journeyId: 'contact-directory',
	type: 'purchase.recorded',
	contactId: 'fixture-contact',
	idempotencyKey: `fixture-${id}`,
	occurredAt: at,
	payload: { productId: 'fixture-product', at, sameOffer: false },
})
const accepted = { status: 'accepted' } as const
const busy = {
	status: 'failed',
	reason: 'overloaded',
	httpStatus: 503,
} as const

describe('purchase replay CLI pacing', () => {
	it('defaults to dry run and 50; only permits reducing batch size', () => {
		expect(parsePurchaseReplayArgs([])).toEqual({ apply: false, batchSize: 50 })
		expect(parsePurchaseReplayArgs(['--apply', '--batch-size=25'])).toEqual({
			apply: true,
			batchSize: 25,
		})
		for (const arg of [
			'--batch-size=0',
			'--batch-size=51',
			'--batch-size=Infinity',
			'--typo',
		]) {
			expect(() => parsePurchaseReplayArgs([arg])).toThrow()
		}
		expect(() => parsePurchaseReplayArgs(['--apply', '--apply'])).toThrow()
	})

	it('paces by logical posts across the whole scan, without parallel bursts', async () => {
		const order: string[] = []
		const wait = vi.fn(async (ms: number) => {
			order.push(`wait:${ms}`)
		})
		const send = pacedPurchaseReplay(
			async (e) => {
				order.push(e.idempotencyKey)
				return accepted
			},
			50,
			wait,
		)
		for (let id = 1; id <= 51; id++) await send(event(id))
		expect(order.slice(-4)).toEqual([
			'fixture-49',
			'fixture-50',
			'wait:10000',
			'fixture-51',
		])
		expect(wait).toHaveBeenCalledOnce()
	})

	it('uses the same event on 503 and honors Retry-After above exponential backoff', async () => {
		const wait = vi.fn(async (_ms: number) => undefined)
		const post = vi.fn(
			async (_event: DrovrShadowEvent): Promise<DrovrDeliveryOutcome> =>
				accepted,
		)
		post
			.mockResolvedValueOnce(busy)
			.mockResolvedValueOnce({ ...busy, retryAfterMs: 45_000 })
			.mockResolvedValueOnce({
				status: 'failed',
				reason: 'rate limited',
				httpStatus: 429,
				retryAfterMs: 180_000,
			})
		const send = pacedPurchaseReplay(post, 1, wait)
		const first = event(1)
		await expect(send(first)).resolves.toEqual(accepted)
		expect(wait.mock.calls).toEqual([[30_000], [60_000], [180_000]])
		expect(post.mock.calls.every(([sent]) => sent === first)).toBe(true)
		await send(event(2))
		expect(wait).toHaveBeenLastCalledWith(10_000)
	})

	it('stops after the retry budget or immediately on a permanent refusal', async () => {
		const wait = vi.fn(async (_ms: number) => undefined)
		const post = vi.fn(
			async (_event: DrovrShadowEvent): Promise<DrovrDeliveryOutcome> => busy,
		)
		const send = pacedPurchaseReplay(post, 25, wait)
		await expect(send(event(1))).resolves.toEqual(busy)
		expect(wait.mock.calls).toEqual([
			[30_000],
			[60_000],
			[120_000],
			[240_000],
			[480_000],
			[960_000],
		])
		const refusal = {
			status: 'rejected',
			httpStatus: 422,
			problem: null,
		} as const
		post.mockResolvedValueOnce(refusal)
		await expect(send(event(2))).resolves.toEqual(refusal)
		expect(wait).toHaveBeenCalledTimes(6)
	})
})
