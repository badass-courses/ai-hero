import { describe, expect, it, vi } from 'vitest'

import {
	buildAgentPrompt,
	copyAgentPrompt,
	createAgentPrompt,
	agentPromptReducer,
	startGestureClipboardWrite,
	AGENT_PROMPT_TIMEOUT_MS,
	isAgentPromptTokenActive,
} from './analytics-agent-api-card'

describe('analytics agent prompt', () => {
	const issuedAt = new Date('2026-09-22T00:00:00.000Z')

	it('builds a prompt from the generated token without persistence', () => {
		const prompt = buildAgentPrompt({
			appName: 'AI Hero',
			endpoint: 'https://example.test/api/analytics',
			token: 'token-for-test-only',
			ttlLabel: '90 days',
			expiresAt: '2026-12-21T00:00:00.000Z',
			surfaces: [{
				name: 'summary',
				description: 'Revenue overview',
				category: 'revenue',
			}],
		})

		expect(prompt).toContain('Bearer token-for-test-only')
		expect(prompt).toContain('summary')
		expect(prompt).not.toContain('localStorage')
	})

	it('keeps token generation separate from a copy retry', async ({ onTestFinished }) => {
		vi.useFakeTimers({ now: issuedAt })
		onTestFinished(() => {
			vi.useRealTimers()
		})
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						token: 'token-for-test-only',
						ttlLabel: '90 days',
						expiresAt: '2026-12-21T00:00:00.000Z',
					}),
				),
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						surfaces: [],
					}),
				),
			)

		const result = await createAgentPrompt({
				appName: 'AI Hero',
				endpoint: 'https://example.test/api/analytics',
				fetchImpl,
			})
		const writeText = vi.fn().mockRejectedValue(new Error('clipboard denied'))

		await expect(copyAgentPrompt(result.prompt, { writeText })).rejects.toThrow(
			'clipboard denied',
		)
		await expect(copyAgentPrompt(result.prompt, { writeText })).rejects.toThrow(
			'clipboard denied',
		)

		expect(fetchImpl).toHaveBeenCalledTimes(2)
		expect(writeText).toHaveBeenCalledTimes(2)
	})

	it('contains a synchronous navigator.clipboard.write throw', () => {
		vi.stubGlobal('navigator', {
			clipboard: {
				write: vi.fn(() => {
					throw new Error('clipboard sync failure')
				}),
			},
		})
		vi.stubGlobal(
			'ClipboardItem',
			class {
				constructor(_items: unknown) {}
			},
		)

		expect(startGestureClipboardWrite()).toBeNull()
		vi.unstubAllGlobals()
	})

	it('turns a synchronous writeText throw into a rejected copy operation', async () => {
		const writeText = vi.fn(() => {
			throw new Error('clipboard sync failure')
		})

		await expect(copyAgentPrompt('prompt text', { writeText })).rejects.toThrow(
			'clipboard sync failure',
		)
	})

	it('bounds a hung optional catalog and still returns a token prompt', async () => {
		vi.useFakeTimers({ now: issuedAt })
		try {
			const fetchImpl = vi
				.fn()
				.mockResolvedValueOnce(
					new Response(
						JSON.stringify({
							token: 'token-for-test-only',
							ttlLabel: '90 days',
							expiresAt: '2026-12-21T00:00:00.000Z',
						}),
					),
				)
				.mockImplementationOnce(() => new Promise<Response>(() => undefined))

			const resultPromise = createAgentPrompt({
				appName: 'AI Hero',
				endpoint: 'https://example.test/api/analytics',
				fetchImpl,
			})
			await vi.advanceTimersByTimeAsync(AGENT_PROMPT_TIMEOUT_MS)

			await expect(resultPromise).resolves.toMatchObject({
				prompt: expect.stringContaining('Bearer token-for-test-only'),
				expiresAt: '2026-12-21T00:00:00.000Z',
			})
		} finally {
			vi.useRealTimers()
		}
	})

	it('treats expiry as active only before the clock reaches it', () => {
		const expiresAt = '2026-12-21T00:00:00.000Z'
		const expiry = Date.parse(expiresAt)
		expect(isAgentPromptTokenActive(expiresAt, expiry - 1)).toBe(true)
		expect(isAgentPromptTokenActive(expiresAt, expiry)).toBe(false)
		expect(isAgentPromptTokenActive('not-a-date', expiry - 1)).toBe(false)
		expect(isAgentPromptTokenActive(null, expiry - 1)).toBe(false)
	})

	it('transitions a denied clipboard into a manual-copy state with the prompt intact', () => {
		const generating = agentPromptReducer(
			{ status: 'idle', prompt: null, expiresAt: null, error: null },
			{ type: 'generate-start' },
		)
		const copied = agentPromptReducer(generating, {
			type: 'copied',
			prompt: 'prompt text',
			expiresAt: '2026-12-21T00:00:00.000Z',
		})
		expect(copied).toMatchObject({
			status: 'copied',
			prompt: 'prompt text',
			expiresAt: '2026-12-21T00:00:00.000Z',
		})

		const manual = agentPromptReducer(generating, {
			type: 'manual-copy',
			prompt: 'prompt text',
			expiresAt: '2026-12-21T00:00:00.000Z',
			error: 'Clipboard access was denied. Select the prompt below and copy it.',
		})

		expect(manual).toEqual({
			status: 'manual-copy',
			prompt: 'prompt text',
			expiresAt: '2026-12-21T00:00:00.000Z',
			error: 'Clipboard access was denied. Select the prompt below and copy it.',
		})
	})
})
