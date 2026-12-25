import { beforeEach, expect, it, vi } from 'vitest'

// Server reads of a visitor's code outside the Course Builder route. A refused
// code must get the same answer as one that has never existed, with no read.

const mocks = vi.hoisted(() => ({
	refused: false,
	cookie: '',
	row: undefined as Record<string, unknown> | undefined,
	read: vi.fn(),
}))

vi.mock('@/lib/coupon-tries', () => ({
	couponTryRefused: async () => mocks.refused,
}))
vi.mock('next/headers', () => ({
	cookies: async () => ({ get: () => ({ value: mocks.cookie }) }),
}))
vi.mock(
	'@/lib/subscriber-marketing/evergreen-offer-journey/coupon-authority',
	() => ({
		readCouponEvidence: () => ({
			coupon: { expiresAt: '2100-01-01T00:00:00.000Z' },
		}),
	}),
)
vi.mock('@/lib/paid-coupon-usage', () => ({
	withEffectivePaidCouponUsage: async (_db: unknown, row: unknown) => row,
}))
vi.mock('@/db', () => {
	const rows = async () => {
		mocks.read()
		return mocks.row ? [mocks.row] : []
	}
	return {
		db: {
			select: () => ({ from: () => ({ where: () => ({ limit: rows }) }) }),
		},
		acquireDatabaseConnection: async () => ({
			query: async () => [await rows()],
			release: () => {},
		}),
	}
})

// The offer status handler imports these on first use; load them outside a test's
// time limit.
import '@/db'
import '@/db/schema'
import '@/lib/paid-coupon-usage'
import { evergreenOfferStatusHandler } from '@/server/evergreen-offer-status'
import { presentedEarlyBirdCode } from '@/lib/c5-pricing/early-bird-code-server'

const evergreenId = `eoj-coupon:${'a'.repeat(64)}`
const row = (id: string) => ({
	id,
	status: 1,
	expires: new Date('2030-01-01T00:00:00Z'),
	maxUses: 1,
	usedCount: 0,
	percentageDiscount: '0.2',
	amountDiscount: null,
	restrictedToProductId: 'product-test',
	organizationId: null,
	fields: {},
})

beforeEach(() => {
	vi.clearAllMocks()
	mocks.refused = false
	mocks.row = undefined
	mocks.cookie = 'coupon_knowncode'
})

it.each([
	[
		'the offer status route',
		row(evergreenId),
		async () =>
			(
				await evergreenOfferStatusHandler(
					new Request(
						`https://example.test/api/evergreen/offer-status?coupon=${encodeURIComponent(evergreenId)}`,
					),
				)
			).text(),
	],
	[
		'the early-bird cookie',
		row('coupon_knowncode'),
		async () => JSON.stringify(await presentedEarlyBirdCode()),
	],
])('%s', async (_name, known, run) => {
	const unknown = await run()
	mocks.row = known
	const found = await run()
	expect(found).not.toBe(unknown)
	expect(mocks.read).toHaveBeenCalledTimes(2)

	mocks.refused = true
	expect(await run()).toBe(unknown)
	expect(mocks.read).toHaveBeenCalledTimes(2)
})
