import { createHmac } from 'node:crypto'
import { Inngest } from 'inngest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const KEY_BODY = 'ab'.repeat(32)
const SIGNING_KEY = ['signkey', 'test', KEY_BODY].join('-')

const { calls, config } = vi.hoisted(() => ({
	calls: [] as { url: string; body: any }[],
	config: {} as Record<string, unknown>,
}))

vi.mock('@/inngest/inngest.config', () => ({ inngestConfig: config }))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('@/server/logger', () => ({ log: { error: vi.fn() } }))

async function put(address: string, init: RequestInit = {}) {
	const { PUT } = await import('@/app/api/inngest/route')
	return (PUT as unknown as (request: Request) => Promise<Response>)(
		new Request(address, { method: 'PUT', ...init }),
	)
}

/** The real SDK, with only its outgoing calls caught. */
beforeEach(() => {
	vi.resetModules()
	vi.stubEnv('VERCEL_ENV', 'production')
	vi.stubEnv('INNGEST_SERVE_HOST', '')
	vi.stubEnv('INNGEST_DEV', '0')
	calls.length = 0
	const client = new Inngest({
		id: 'app',
		isDev: false,
		fetch: (async (url: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
			return Response.json({ modified: true })
		}) as typeof fetch,
	})
	config.client = client
	config.signingKey = SIGNING_KEY
	config.functions = [
		client.createFunction({ id: 'job' }, { event: 'made/up' }, async () => 1),
	]
})

const PLAIN = 'https://www.aihero.dev/api/inngest'

describe('registering our jobs', () => {
	it.each([
		['our own sync', 'https://ai-hero-abc-skillrecordings.vercel.app/api/inngest'],
		['a query', 'https://www.aihero.dev/api/inngest?x=%2F%2Fevil.com'],
		['a deploy id', 'https://www.aihero.dev/api/inngest?deployId=dpl_old'],
		['a job id', 'https://www.aihero.dev/api/inngest?fnId=other&stepId=step'],
		['a path of its own', 'https://www.aihero.dev/api/%69nngest;x?y=1#z'],
	])('registers the plain address after %s', async (_, address) => {
		const response = await put(address)

		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({ modified: true })
		expect(calls).toHaveLength(1)
		expect(calls[0]!.url).toBe('https://api.inngest.com/fn/register')
		expect(calls[0]!.body.url).toBe(PLAIN)
		expect(calls[0]!.body.deployId).toBeUndefined()

		const steps = calls[0]!.body.functions.flatMap((fn: any) =>
			Object.values(fn.steps).map((step: any) => step.runtime.url),
		)
		expect(steps).toEqual([`${PLAIN}?fnId=app-job&stepId=step`])
	})

	it('still answers a signed sync from Inngest', async () => {
		const body = JSON.stringify({ url: PLAIN })
		const t = String(Math.floor(Date.now() / 1000))
		const s = createHmac('sha256', KEY_BODY)
			.update(body)
			.update(t)
			.digest('hex')
		const headers = {
			'content-type': 'application/json',
			'x-inngest-sync-kind': 'in_band',
		}

		const signed = await put(`${PLAIN}?x=1`, {
			body,
			headers: { ...headers, 'x-inngest-signature': `t=${t}&s=${s}` },
		})
		expect(signed.status).toBe(200)
		expect(await signed.json()).toMatchObject({ app_id: 'app', url: PLAIN })

		const forged = await put(PLAIN, {
			body,
			headers: { ...headers, 'x-inngest-signature': `t=${t}&s=${'0'.repeat(64)}` },
		})
		expect(forged.status).toBe(401)
		expect(calls).toHaveLength(0)
	})
})
