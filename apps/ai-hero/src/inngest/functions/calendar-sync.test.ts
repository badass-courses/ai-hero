import { expect, it, vi } from 'vitest'

vi.mock('@/db', () => ({ courseBuilderAdapter: {}, db: {} }))
vi.mock('@/lib/events-query', () => ({ getEventOrEventSeries: vi.fn() }))
vi.mock('@/lib/google-calendar', () => ({}))
vi.mock('../inngest.server', () => ({
	inngest: {
		createFunction: (_config: unknown, _trigger: unknown, run: unknown) => run,
	},
}))

import { handleRefundAndRemoveFromCalendar } from './calendar-sync'

it('logs only the event id when a refund has no charge', async () => {
	const logger = { error: vi.fn(), info: vi.fn() }
	const run = handleRefundAndRemoveFromCalendar as unknown as (
		context: unknown,
	) => Promise<unknown>

	await expect(
		run({
			event: {
				id: 'event-1',
				data: { note: 'made-up-detail' },
				user: { email: 'made-up@example.test' },
			},
			step: {},
			logger,
		}),
	).rejects.toThrow('missing chargeId')

	expect(logger.error.mock.calls).toEqual([
		['No chargeId found in the event data.', { eventId: 'event-1' }],
	])
})
