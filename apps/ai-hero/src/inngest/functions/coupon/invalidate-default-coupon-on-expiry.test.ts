import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	revalidateTag: vi.fn(),
	warn: vi.fn(),
	findFirst: vi.fn(),
}))

vi.mock('next/cache', () => ({
	revalidateTag: mocks.revalidateTag,
}))
vi.mock('@/server/logger', () => ({
	log: { warn: mocks.warn },
}))
vi.mock('@/db', () => ({
	db: { query: { coupon: { findFirst: mocks.findFirst } } },
}))
vi.mock('@/db/schema', () => ({
	coupon: { id: 'coupon.id' },
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (config: unknown, trigger: unknown, handler: unknown) => ({
			config,
			trigger,
			handler,
		}),
	},
}))

import { DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT } from '@/inngest/events/default-coupon-expiry'
import {
	invalidateDefaultCoupon,
	scheduleDefaultCouponExpiryInvalidation,
	withDefaultCouponInvalidation,
} from '@/lib/default-coupon-invalidation'

import {
	INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG,
	invalidateDefaultCouponOnExpiry,
	runInvalidateDefaultCouponOnExpiry,
	type CouponExpiryStepTools,
} from './invalidate-default-coupon-on-expiry'

/**
 * Evaluates the exact `cancelOn[0].if` CEL condition registered on the
 * Inngest function against an original triggering event and a new incoming
 * event.
 */
function matchesCancelOnRule(
	original: { couponId: string; expiresAt: string | null },
	incoming: { couponId: string; expiresAt: string | null },
) {
	const expr = INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG.cancelOn[0].if
	expect(expr).toBe(
		'async.data.couponId == event.data.couponId && async.data.expiresAt != event.data.expiresAt',
	)
	return (
		incoming.couponId === original.couponId &&
		incoming.expiresAt !== original.expiresAt
	)
}

function makeStepTools() {
	const sleepUntil = vi.fn(async (_id: string, _time: Date | string) => {})
	const run = vi.fn(async <T,>(_id: string, fn: () => Promise<T> | T) => fn())
	const step: CouponExpiryStepTools = { sleepUntil, run }
	return { step, sleepUntil, run }
}

describe('invalidateDefaultCouponOnExpiry Inngest function', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.findFirst.mockResolvedValue(null)
	})

	it('is registered in inngest.config.ts with couponId+expiresAt idempotency and cancelOn changed expiry', () => {
		const configSrc = readFileSync(
			path.resolve(process.cwd(), 'src/inngest/inngest.config.ts'),
			'utf8',
		)
		expect(configSrc).toContain('invalidateDefaultCouponOnExpiry')

		expect(INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG.id).toBe(
			'invalidate-default-coupon-on-expiry',
		)
		expect(INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG.idempotency).toBe(
			'event.data.couponId + ":" + (event.data.expiresAt ?? "none")',
		)
		expect(INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG.cancelOn).toEqual([
			{
				event: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
				if: 'async.data.couponId == event.data.couponId && async.data.expiresAt != event.data.expiresAt',
			},
		])
		expect((invalidateDefaultCouponOnExpiry as any).trigger).toEqual({
			event: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
		})
	})

	it('sleeps until the exact coupon expires instant and revalidates default-coupon with expire: 0', async () => {
		const nowMs = Date.parse('2026-12-20T12:00:00.000Z')
		const expiresAt = '2026-12-21T08:00:00.000Z'
		let currentNow = nowMs

		const { step, sleepUntil, run } = makeStepTools()
		sleepUntil.mockImplementation(async (_id, target) => {
			currentNow = new Date(target).getTime()
		})

		const result = await runInvalidateDefaultCouponOnExpiry({
			event: { data: { couponId: 'coupon_sale_149', expiresAt } },
			step,
			deps: {
				now: () => currentNow,
				invalidate: invalidateDefaultCoupon,
				getCurrentCouponExpiry: async () => new Date(expiresAt),
			},
		})

		expect(sleepUntil).toHaveBeenCalledTimes(1)
		expect(sleepUntil).toHaveBeenCalledWith(
			'wait-for-default-coupon-expiry',
			new Date(expiresAt),
		)
		expect(run).toHaveBeenCalledTimes(1)
		expect(run.mock.calls[0]![0]).toBe('revalidate-default-coupon')
		expect(mocks.revalidateTag).toHaveBeenCalledTimes(1)
		expect(mocks.revalidateTag).toHaveBeenCalledWith('default-coupon', {
			expire: 0,
		})
		expect(result).toEqual({
			invalidated: true,
			couponId: 'coupon_sale_149',
			expiresAt,
		})
	})

	it('cancels prior run when expiry changes and no-ops if a stale run wakes after DB expiry moved forward', async () => {
		const original = {
			couponId: 'coupon_sale_149',
			expiresAt: '2026-12-21T08:00:00.000Z',
		}
		const updated = {
			couponId: 'coupon_sale_149',
			expiresAt: '2026-12-25T08:00:00.000Z',
		}
		const otherCoupon = {
			couponId: 'coupon_other',
			expiresAt: '2026-12-25T08:00:00.000Z',
		}

		// Inngest cancelOn matches changed expiry for the same coupon, not duplicate or other coupon.
		expect(matchesCancelOnRule(original, updated)).toBe(true)
		expect(matchesCancelOnRule(original, original)).toBe(false)
		expect(matchesCancelOnRule(original, otherCoupon)).toBe(false)
		expect(
			matchesCancelOnRule(original, {
				couponId: 'coupon_sale_149',
				expiresAt: null,
			}),
		).toBe(true)

		// Even if an old run somehow wakes up after the DB expiry was extended,
		// it checks the DB row and no-ops without invalidating early.
		let currentNow = Date.parse('2026-12-20T12:00:00.000Z')
		const oldStep = makeStepTools()
		oldStep.sleepUntil.mockImplementation(async (_id, target) => {
			currentNow = new Date(target).getTime()
		})

		const staleResult = await runInvalidateDefaultCouponOnExpiry({
			event: { data: original },
			step: oldStep.step,
			deps: {
				now: () => currentNow,
				invalidate: invalidateDefaultCoupon,
				getCurrentCouponExpiry: async () => new Date(updated.expiresAt),
			},
		})

		expect(staleResult).toEqual({
			invalidated: false,
			reason: 'expiry-changed',
			couponId: 'coupon_sale_149',
			scheduledExpiresAt: original.expiresAt,
			currentExpiresAt: updated.expiresAt,
		})
		expect(mocks.revalidateTag).not.toHaveBeenCalled()

		// Fresh run for the updated expiry sleeps to the new target and invalidates.
		const newStep = makeStepTools()
		newStep.sleepUntil.mockImplementation(async (_id, target) => {
			currentNow = new Date(target).getTime()
		})
		const freshResult = await runInvalidateDefaultCouponOnExpiry({
			event: { data: updated },
			step: newStep.step,
			deps: {
				now: () => currentNow,
				invalidate: invalidateDefaultCoupon,
				getCurrentCouponExpiry: async () => new Date(updated.expiresAt),
			},
		})

		expect(newStep.sleepUntil).toHaveBeenCalledWith(
			'wait-for-default-coupon-expiry',
			new Date(updated.expiresAt),
		)
		expect(mocks.revalidateTag).toHaveBeenCalledTimes(1)
		expect(mocks.revalidateTag).toHaveBeenCalledWith('default-coupon', {
			expire: 0,
		})
		expect(freshResult).toEqual({
			invalidated: true,
			couponId: 'coupon_sale_149',
			expiresAt: updated.expiresAt,
		})
	})

	it('skips sleep and invalidation when expiresAt is cleared (null)', async () => {
		const { step, sleepUntil, run } = makeStepTools()
		const result = await runInvalidateDefaultCouponOnExpiry({
			event: { data: { couponId: 'coupon_sale_149', expiresAt: null } },
			step,
			deps: {
				now: () => Date.parse('2026-12-20T12:00:00.000Z'),
				invalidate: invalidateDefaultCoupon,
				getCurrentCouponExpiry: async () => null,
			},
		})
		expect(sleepUntil).not.toHaveBeenCalled()
		expect(run).not.toHaveBeenCalled()
		expect(mocks.revalidateTag).not.toHaveBeenCalled()
		expect(result).toEqual({ invalidated: false, reason: 'no-expiry' })
	})

	it('emits expiry-scheduled event from withDefaultCouponInvalidation for default/site-wide coupons with expires', async () => {
		const expires = new Date('2026-12-21T08:00:00.000Z')
		const sent: unknown[] = []
		const sendEvent = vi.fn(async (evt: unknown) => {
			sent.push(evt)
		})

		const wrapped = withDefaultCouponInvalidation(
			{
				createCoupon: vi.fn(async () => ({ id: 'coupon_default_1' })),
			} as any,
			invalidateDefaultCoupon,
			(input) => scheduleDefaultCouponExpiryInvalidation(input, sendEvent),
		)

		await wrapped.createCoupon({
			default: true,
			restrictedToProductId: 'prod-1',
			expires,
		} as any)

		expect(mocks.revalidateTag).toHaveBeenCalledWith('default-coupon', {
			expire: 0,
		})
		expect(sent).toEqual([
			{
				name: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
				data: {
					couponId: 'coupon_default_1',
					expiresAt: expires.toISOString(),
				},
			},
		])

		// Non-default product-restricted coupon does not schedule default-coupon invalidation.
		sent.length = 0
		await wrapped.createCoupon({
			default: false,
			restrictedToProductId: 'prod-1',
			expires,
		} as any)
		expect(sent).toEqual([])
	})
})
