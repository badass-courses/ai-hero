import { readFileSync } from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	create: vi.fn(),
	close: vi.fn(),
	error: vi.fn(),
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: { createFunction: mocks.create },
}))
vi.mock('@/lib/open-checkouts', () => ({ closeOtherCheckouts: mocks.close }))
vi.mock('@/server/logger', () => ({ log: { error: mocks.error } }))

import './close-other-checkouts'

const [config, trigger, handler] = mocks.create.mock.calls[0]!
const data = { purchaseId: 'purchase-1' }
const step = { run: (_: string, fn: () => unknown) => fn() }

beforeEach(() => {
	mocks.close.mockReset()
	mocks.error.mockReset()
})

it('runs once for every new purchase, apart from everything else', async () => {
	expect(trigger).toEqual({ event: 'commerce/new-purchase-created' })
	expect(config).toMatchObject({ idempotency: 'event.data.purchaseId' })
	mocks.close.mockResolvedValue({ closed: ['cs_1'] })
	expect(await handler({ event: { data }, step })).toEqual({ closed: ['cs_1'] })
	expect(mocks.close.mock.calls).toEqual([['purchase-1']])
	expect(
		readFileSync('src/inngest/inngest.config.ts', 'utf8').match(
			/^\tcloseOtherCheckoutsAfterPurchase,$/gm,
		),
	).toHaveLength(1)
})

it('is tried again after a failure, and says so when it gives up', async () => {
	mocks.close.mockRejectedValue(new Error('down'))
	await expect(handler({ event: { data }, step })).rejects.toThrow('down')
	expect(config.retries).toBeUndefined()

	await config.onFailure({
		event: { data: { event: { data } } },
		error: new Error('down'),
	})
	expect(mocks.error.mock.calls).toEqual([
		[
			'checkout.others_not_expired',
			{ purchaseId: 'purchase-1', error: 'down' },
		],
	])
})
