import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createActor, waitFor } from 'xstate'

import { pricingMachine } from '@coursebuilder/commerce/pricing-state-machine'

const product = { id: 'product-1', type: 'self-paced' } as any
const seat = (more: Record<string, unknown> = {}) => ({
	status: 'Valid',
	product: { id: product.id },
	bulkCouponId: 'team',
	bulkCoupon: { status: 1, maxUses: 5, usedCount: 2 },
	...more,
})
const place = { status: 'Valid', product: { id: product.id } }

type Answer = { json: () => unknown; ok?: boolean }
let answers: {
	purchases: Array<(a: Answer) => void>
	prices: Array<(a: Answer) => void>
}

beforeEach(() => {
	answers = { purchases: [], prices: [] }
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string) => {
			const kind = url.includes('/purchases') ? 'purchases' : 'prices'
			return new Promise((resolve) => answers[kind].push(resolve as any))
		}),
	)
})
afterEach(() => {
	vi.unstubAllGlobals()
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const start = (userId: string | undefined = 'user-1') => {
	const box = createActor(pricingMachine, { input: { product, userId } as any })
	box.start()
	return box
}
const priced = { ok: true, json: () => ({ calculatedPrice: 299 }) }

describe.each(['price first', 'purchases first'])(
	'what a visitor already owns, with the %s',
	(order) => {
		it.each([
			['a team seat nobody took', [seat()], { canUseTeamSeat: true }],
			['a place of their own', [place], { isPreviouslyPurchased: true }],
			[
				'nothing left',
				[seat({ bulkCoupon: { status: 1, maxUses: 2, usedCount: 2 } })],
				{ canUseTeamSeat: false, isPreviouslyPurchased: false },
			],
		])('reaches the page: %s', async (_, purchases, owned) => {
			const box = start()
			const replies = [
				() => answers.prices[0]?.(priced),
				() => answers.purchases[0]?.({ json: () => purchases }),
			]
			if (order === 'purchases first') replies.reverse()
			for (const reply of replies) {
				reply()
				await settle()
			}
			expect(box.getSnapshot()).toMatchObject({
				value: 'Ready To Buy',
				context: { formattedPrice: { calculatedPrice: 299 }, ...owned },
			})
			box.stop()
		})
	},
)

it('reaches the page while another price loads, and is asked for once', async () => {
	const box = start()
	answers.prices[0]?.(priced)
	await waitFor(box, (state) => state.matches('Ready To Buy'))
	box.send({ type: 'SET_MERCHANT_COUPON', merchantCoupon: undefined })
	expect(box.getSnapshot().value).toBe('Loading Pricing Data')
	answers.purchases[0]?.({ json: () => [seat()] })
	await settle()
	expect(box.getSnapshot().context.canUseTeamSeat).toBe(true)
	answers.prices[1]?.(priced)
	await waitFor(box, (state) => state.matches('Ready To Buy'))
	expect(box.getSnapshot().context.canUseTeamSeat).toBe(true)
	expect(answers.purchases).toHaveLength(1)
	box.stop()
})

it('reaches the page when the price fails', async () => {
	const box = start()
	answers.prices[0]?.({ ok: false, json: () => null })
	await waitFor(box, (state) => state.matches('Price Load Failed'))
	answers.purchases[0]?.({ json: () => [seat()] })
	await settle()
	expect(box.getSnapshot().context.canUseTeamSeat).toBe(true)
	box.stop()
})
