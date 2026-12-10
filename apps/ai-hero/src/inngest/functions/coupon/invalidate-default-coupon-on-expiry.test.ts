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
	coupon: {
		id: 'coupon.id',
		status: 'coupon.status',
		default: 'coupon.default',
		restrictedToProductId: 'coupon.restrictedToProductId',
		expires: 'coupon.expires',
	},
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
import { invalidateDefaultCoupon } from '@/lib/default-coupon-invalidation'

import {
	DEFAULT_COUPON_EXPIRY_SWEEP_CRON,
	DEFAULT_COUPON_EXPIRY_SWEEP_LOOKAHEAD_MS,
	INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG,
	SWEEP_DEFAULT_COUPON_EXPIRIES_CONFIG,
	invalidateDefaultCouponOnExpiry,
	isEligibleForExpirySweep,
	runInvalidateDefaultCouponOnExpiry,
	runSweepDefaultCouponExpiries,
	sweepDefaultCouponExpiries,
	type CouponExpiryStepTools,
	type CouponExpirySweepRow,
	type CouponExpirySweepStepTools,
} from './invalidate-default-coupon-on-expiry'

function makeHandlerStepTools() {
	const sleepUntil = vi.fn(async (_id: string, _time: Date | string) => {})
	const run = vi.fn(async (_id: string, fn: () => Promise<any> | any) => fn())
	const step: CouponExpiryStepTools = { sleepUntil, run }
	return { step, sleepUntil, run }
}

function makeSweepStepTools() {
	const run = vi.fn(async (_id: string, fn: () => Promise<any> | any) => fn())
	const sendEvent = vi.fn(async (_id: string, _event: unknown) => ({ ids: [] }))
	const step: CouponExpirySweepStepTools = { run, sendEvent }
	return { step, run, sendEvent }
}

describe('default-coupon expiry sweep and invalidation Inngest functions', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.findFirst.mockResolvedValue(null)
	})

	it('registers both the 15-minute cron sweep and idempotent expiry handler in inngest.config.ts', () => {
		const configSrc = readFileSync(
			path.resolve(process.cwd(), 'src/inngest/inngest.config.ts'),
			'utf8',
		)
		expect(configSrc).toContain('sweepDefaultCouponExpiries')
		expect(configSrc).toContain('invalidateDefaultCouponOnExpiry')

		expect(SWEEP_DEFAULT_COUPON_EXPIRIES_CONFIG.id).toBe(
			'sweep-default-coupon-expiries',
		)
		expect((sweepDefaultCouponExpiries as any).trigger).toEqual({
			cron: DEFAULT_COUPON_EXPIRY_SWEEP_CRON,
		})
		expect(DEFAULT_COUPON_EXPIRY_SWEEP_CRON).toBe('*/15 * * * *')
		expect(DEFAULT_COUPON_EXPIRY_SWEEP_LOOKAHEAD_MS).toBe(2 * 60 * 60 * 1000)

		expect(INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG.id).toBe(
			'invalidate-default-coupon-on-expiry',
		)
		expect(INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG.idempotency).toBe(
			'event.data.couponId + ":" + (event.data.expiresAt ?? "none")',
		)
		expect((invalidateDefaultCouponOnExpiry as any).trigger).toEqual({
			event: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
		})
	})

	it('cron sweep selects active default/unrestricted coupons in (now, now + 2h] and sends one event per coupon', async () => {
		const now = new Date('2026-12-21T06:30:00.000Z')
		const windowEnd = new Date(
			now.getTime() + DEFAULT_COUPON_EXPIRY_SWEEP_LOOKAHEAD_MS,
		)

		const rows: CouponExpirySweepRow[] = [
			// Eligible: active default coupon restricted to a product, inside (now, now + 2h]
			{
				id: 'coupon_default_inside',
				status: 1,
				default: true,
				restrictedToProductId: 'prod-cohort-1',
				expires: new Date('2026-12-21T08:00:00.000Z'),
			},
			// Eligible: active site-wide (unrestricted) coupon right at the upper boundary (now + 2h)
			{
				id: 'coupon_sitewide_boundary',
				status: 1,
				default: false,
				restrictedToProductId: null,
				expires: new Date(windowEnd.getTime()),
			},
			// Excluded: outside the 2h lookahead window (+2h 1ms)
			{
				id: 'coupon_outside_window',
				status: 1,
				default: true,
				restrictedToProductId: 'prod-cohort-1',
				expires: new Date(windowEnd.getTime() + 1),
			},
			// Excluded: already expired (at exact `now` and in the past)
			{
				id: 'coupon_at_now',
				status: 1,
				default: true,
				restrictedToProductId: null,
				expires: new Date(now.getTime()),
			},
			{
				id: 'coupon_already_expired',
				status: 1,
				default: true,
				restrictedToProductId: null,
				expires: new Date('2026-12-21T06:00:00.000Z'),
			},
			// Excluded: non-default coupon restricted to a single product
			{
				id: 'coupon_non_default_restricted',
				status: 1,
				default: false,
				restrictedToProductId: 'prod-cohort-1',
				expires: new Date('2026-12-21T07:30:00.000Z'),
			},
			// Excluded: inactive coupon (status !== 1)
			{
				id: 'coupon_inactive',
				status: 0,
				default: true,
				restrictedToProductId: null,
				expires: new Date('2026-12-21T07:30:00.000Z'),
			},
			// Excluded: no expiry
			{
				id: 'coupon_no_expiry',
				status: 1,
				default: true,
				restrictedToProductId: null,
				expires: null,
			},
		]

		expect(
			rows
				.filter((row) => isEligibleForExpirySweep(row, now, windowEnd))
				.map((r) => r.id),
		).toEqual(['coupon_default_inside', 'coupon_sitewide_boundary'])

		const { step, run, sendEvent } = makeSweepStepTools()
		const findExpiringCoupons = vi.fn(async () => rows)

		const result = await runSweepDefaultCouponExpiries({
			step,
			deps: {
				now: () => now,
				findExpiringCoupons,
			},
		})

		expect(run).toHaveBeenCalledTimes(1)
		expect(run.mock.calls[0]![0]).toBe('find-expiring-default-coupons')
		expect(findExpiringCoupons).toHaveBeenCalledWith(now, windowEnd)
		expect(sendEvent).toHaveBeenCalledTimes(2)
		expect(sendEvent).toHaveBeenNthCalledWith(
			1,
			'schedule-expiry-coupon_default_inside',
			{
				name: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
				data: {
					couponId: 'coupon_default_inside',
					expiresAt: '2026-12-21T08:00:00.000Z',
				},
			},
		)
		expect(sendEvent).toHaveBeenNthCalledWith(
			2,
			'schedule-expiry-coupon_sitewide_boundary',
			{
				name: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
				data: {
					couponId: 'coupon_sitewide_boundary',
					expiresAt: '2026-12-21T08:30:00.000Z',
				},
			},
		)
		expect(result).toEqual({ scheduled: 2 })
	})

	it('sleeps until expiresAt and revalidates default-coupon with expire: 0', async () => {
		let currentNow = Date.parse('2026-12-21T06:30:00.000Z')
		const expiresAt = '2026-12-21T08:00:00.000Z'

		const { step, sleepUntil, run } = makeHandlerStepTools()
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

		expect(sleepUntil).toHaveBeenCalledWith(
			'wait-for-default-coupon-expiry',
			new Date(expiresAt),
		)
		expect(run).toHaveBeenCalledTimes(1)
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

	it('no-ops without invalidating when the coupon row is missing at wake-up', async () => {
		let currentNow = Date.parse('2026-12-21T06:30:00.000Z')
		const expiresAt = '2026-12-21T08:00:00.000Z'

		const { step, sleepUntil } = makeHandlerStepTools()
		sleepUntil.mockImplementation(async (_id, target) => {
			currentNow = new Date(target).getTime()
		})

		const result = await runInvalidateDefaultCouponOnExpiry({
			event: { data: { couponId: 'coupon_deleted', expiresAt } },
			step,
			deps: {
				now: () => currentNow,
				invalidate: invalidateDefaultCoupon,
				getCurrentCouponExpiry: async () => undefined,
			},
		})

		expect(mocks.revalidateTag).not.toHaveBeenCalled()
		expect(result).toEqual({
			invalidated: false,
			reason: 'coupon-missing',
			couponId: 'coupon_deleted',
		})
	})

	it('recheck guard: no-ops when expiry moved later, and handles expiry moved earlier safely', async () => {
		const originalExpiry = '2026-12-21T08:00:00.000Z'
		const laterExpiry = '2026-12-25T08:00:00.000Z'
		const earlierExpiry = '2026-12-21T07:00:00.000Z'

		// Case 1: expiry moved later -> old run wakes at originalExpiry, DB recheck sees laterExpiry > now -> no invalidation.
		let currentNow = Date.parse('2026-12-21T06:30:00.000Z')
		const movedLaterStep = makeHandlerStepTools()
		movedLaterStep.sleepUntil.mockImplementation(async (_id, target) => {
			currentNow = new Date(target).getTime()
		})

		const movedLaterResult = await runInvalidateDefaultCouponOnExpiry({
			event: {
				data: { couponId: 'coupon_sale_149', expiresAt: originalExpiry },
			},
			step: movedLaterStep.step,
			deps: {
				now: () => currentNow,
				invalidate: invalidateDefaultCoupon,
				getCurrentCouponExpiry: async () => new Date(laterExpiry),
			},
		})

		expect(movedLaterResult).toEqual({
			invalidated: false,
			reason: 'expiry-changed',
			couponId: 'coupon_sale_149',
			scheduledExpiresAt: originalExpiry,
			currentExpiresAt: laterExpiry,
		})
		expect(mocks.revalidateTag).not.toHaveBeenCalled()

		// Case 2: expiry moved earlier -> new run invalidates at earlierExpiry,
		// and when the old run later wakes at originalExpiry, DB recheck finds
		// a past expiry (<= now) and performs a harmless idempotent invalidation.
		currentNow = Date.parse('2026-12-21T06:30:00.000Z')
		const earlierRunStep = makeHandlerStepTools()
		earlierRunStep.sleepUntil.mockImplementation(async (_id, target) => {
			currentNow = new Date(target).getTime()
		})

		const earlierRunResult = await runInvalidateDefaultCouponOnExpiry({
			event: {
				data: { couponId: 'coupon_sale_149', expiresAt: earlierExpiry },
			},
			step: earlierRunStep.step,
			deps: {
				now: () => currentNow,
				invalidate: invalidateDefaultCoupon,
				getCurrentCouponExpiry: async () => new Date(earlierExpiry),
			},
		})
		expect(earlierRunResult).toEqual({
			invalidated: true,
			couponId: 'coupon_sale_149',
			expiresAt: earlierExpiry,
		})
		expect(mocks.revalidateTag).toHaveBeenCalledTimes(1)

		// Old run wakes at originalExpiry (after earlierExpiry has passed).
		const oldRunStep = makeHandlerStepTools()
		oldRunStep.sleepUntil.mockImplementation(async (_id, target) => {
			currentNow = new Date(target).getTime()
		})
		const oldRunResult = await runInvalidateDefaultCouponOnExpiry({
			event: {
				data: { couponId: 'coupon_sale_149', expiresAt: originalExpiry },
			},
			step: oldRunStep.step,
			deps: {
				now: () => currentNow,
				invalidate: invalidateDefaultCoupon,
				getCurrentCouponExpiry: async () => new Date(earlierExpiry),
			},
		})
		expect(oldRunResult).toEqual({
			invalidated: true,
			couponId: 'coupon_sale_149',
			expiresAt: originalExpiry,
		})
		expect(mocks.revalidateTag).toHaveBeenCalledTimes(2)
	})
})
