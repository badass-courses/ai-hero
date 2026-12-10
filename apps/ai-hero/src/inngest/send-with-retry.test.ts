import { afterEach, expect, it, vi } from 'vitest'

const { fetchEvent } = vi.hoisted(() => ({ fetchEvent: vi.fn() }))

// Match the server singleton's SDK defaults for event key and branch. Leave
// provider middleware out so nothing but the SDK transport can run here.
vi.mock('@/inngest/inngest.server', async () => {
	const { Inngest } = await import('inngest')
	return { inngest: new Inngest({ id: 'ai-hero', fetch: fetchEvent }) }
})

afterEach(() => {
	vi.unstubAllEnvs()
	vi.resetModules()
	fetchEvent.mockReset()
})

it('keeps direct sends and retry-wrapper sends on the preview branch', async () => {
	vi.stubEnv('VERCEL_ENV', 'preview')
	vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'fixture-preview-branch')
	vi.stubEnv('BRANCH_NAME', '')
	vi.stubEnv('INNGEST_ENV', '')
	vi.stubEnv('INNGEST_DEV', '0')
	vi.stubEnv('INNGEST_EVENT_API_BASE_URL', 'https://events.example.test')
	vi.stubEnv('INNGEST_EVENT_KEY', 'fixture-preview-key')
	fetchEvent.mockImplementation(() =>
		Promise.resolve(Response.json({ status: 200, ids: ['fixture'] })),
	)

	const { inngest } = await import('@/inngest/inngest.server')
	const { sendWithRetry } = await import('./send-with-retry')
	const event = { name: 'subscriber_funnel.reconciler_run_requested', data: {} } as const
	await inngest.send(event)
	const send = vi.spyOn(inngest, 'send').mockRejectedValueOnce(new TypeError('fixture dropped socket'))
	try {
		await sendWithRetry(event, [0])
		expect(send).toHaveBeenCalledTimes(2)
	} finally {
		send.mockRestore()
	}

	expect(fetchEvent).toHaveBeenCalledTimes(2)
	for (const [url, options] of fetchEvent.mock.calls) {
		expect(String(url)).toBe(
			'https://events.example.test/e/fixture-preview-key',
		)
		expect(new Headers(options.headers).get('x-inngest-env')).toBe(
			'fixture-preview-branch',
		)
	}
})
