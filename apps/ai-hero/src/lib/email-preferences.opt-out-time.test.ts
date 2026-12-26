import { expect, it, vi } from 'vitest'

const { send, updateSubscriberPreference } = vi.hoisted(() => ({
	send: vi.fn(async () => undefined),
	updateSubscriberPreference: vi.fn(async () => ({
		status: 'unsubscribed',
		subscribed: false,
	})),
}))

vi.mock('react', () => ({ cache: (fn: unknown) => fn }))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/db/schema', () => ({ communicationPreferences: {}, users: {} }))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send } }))
vi.mock('@/coursebuilder/email-list-provider', () => ({
	emailListProvider: { updateSubscriberPreference },
}))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	serializeError: vi.fn(),
}))
vi.mock('@/server/perf', () => ({
	measureIfSlow: ({ operation }: { operation: () => Promise<unknown> }) =>
		operation(),
}))

import {
	getEmailPreferenceDefinition,
	updateProviderEmailPreference,
} from './email-preferences'

it('dates an opt-out when the person asked, not when Kit took it', async () => {
	await updateProviderEmailPreference({
		subscriberId: '424242',
		subscriberEmail: 'reader@example.test',
		preference: getEmailPreferenceDefinition('newsletter'),
		subscribed: false,
		source: 'unsubscribe-link',
		requestedAt: '2026-10-01T00:00:00.000Z',
	})

	expect(send).toHaveBeenCalledWith(
		expect.objectContaining({
			data: expect.objectContaining({
				email: 'reader@example.test',
				occurredAt: '2026-10-01T00:00:00.000Z',
			}),
		}),
	)
})
