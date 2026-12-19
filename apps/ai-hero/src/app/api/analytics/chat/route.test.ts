import { NextRequest } from 'next/server'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ query: vi.fn(), streamText: vi.fn() }))
vi.mock('@/lib/analytics', () => ({
	getCatalog: () => [
		{ name: 'newsletter/engaged-readers', description: 'Engaged readers' },
	],
	query: mocks.query,
}))
vi.mock('@/lib/analytics-queries', () => ({ traceAttribution: vi.fn() }))
vi.mock('@/server/ability-for-request', () => ({
	getUserAbilityForRequest: async () => ({ ability: { can: () => true } }),
}))
vi.mock('@/server/logger', () => ({ log: { info: vi.fn() } }))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('@ai-sdk/gateway', () => ({ gateway: vi.fn() }))
vi.mock('ai', () => ({
	stepCountIs: vi.fn(),
	streamText: mocks.streamText,
	tool: (tool: unknown) => tool,
}))

import { POST } from './route'

it('directs the agent to the single current/prior report instead of comparing two identical reads', async () => {
	mocks.streamText.mockReturnValue({
		toUIMessageStreamResponse: () => new Response(),
	})
	const response = await POST(
		new NextRequest('https://aihero.example.test/api/analytics/chat', {
			method: 'POST',
			body: JSON.stringify({ messages: [] }),
		}),
	)
	expect(response.status).toBe(200)
	const { tools } = mocks.streamText.mock.calls[0]![0]
	expect(
		await tools.compareRanges.execute({
			surface: 'newsletter/engaged-readers',
			currentRange: '7d',
			previousRange: '30d',
		}),
	).toEqual({
		error: 'Use queryAnalytics and read the current/prior pair in each window.',
	})
	expect(mocks.query).not.toHaveBeenCalled()
})
