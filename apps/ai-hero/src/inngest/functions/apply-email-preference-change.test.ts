import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	updateProviderEmailPreference: vi.fn(async (_: { requestedAt: string }) => ({
		status: 'unsubscribed',
	})),
}))

vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (_config: unknown, _trigger: unknown, handler: unknown) =>
			handler,
	},
}))
vi.mock('@/lib/email-preferences', () => ({
	getEmailPreferenceDefinition: (key: string) => ({ key }),
	syncLocalEmailPreference: async () => undefined,
	updateProviderEmailPreference: mocks.updateProviderEmailPreference,
	validateKitPreferenceIdentity: async () => null,
	verifyKitPreferenceLinkLocally: async () => ({
		status: 'verified',
		subscriber: { email_address: 'reader@example.test' },
	}),
}))
vi.mock('@/server/logger', () => ({ log: { info: vi.fn() } }))

import { applyEmailPreferenceChangeFunction } from './apply-email-preference-change'

it('dates the opt-out when the person asked, in the job and in the Kit write', async () => {
	const requestedAt = '2026-10-01T00:00:00.000Z'
	const sendEvent = vi.fn(async (_id: string, _event: unknown) => undefined)
	const handler = applyEmailPreferenceChangeFunction as unknown as (args: {
		event: unknown
		step: unknown
	}) => Promise<unknown>

	await handler({
		event: {
			data: {
				kitSubscriberId: '424242',
				shKit: 'made-up',
				preferenceKey: 'newsletter',
				subscribed: false,
				source: 'unsubscribe-link',
				requestedAt,
			},
		},
		step: { run: (_id: string, run: () => unknown) => run(), sendEvent },
	})

	expect(sendEvent).toHaveBeenCalledWith(
		expect.any(String),
		expect.objectContaining({
			data: expect.objectContaining({ occurredAt: requestedAt }),
		}),
	)
	expect(mocks.updateProviderEmailPreference).toHaveBeenCalledWith(
		expect.objectContaining({ requestedAt }),
	)
})
