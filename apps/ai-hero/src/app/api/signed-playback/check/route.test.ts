import { generateKeyPairSync } from 'node:crypto'
import { mintPlaybackTokens, signWithMuxKey } from '@/lib/signed-playback'
import {
	askServerCheck,
	fetchServerPasses,
} from '@/lib/signed-playback-server-check'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from './route'

const key = () =>
	Buffer.from(
		generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
			type: 'pkcs8',
			format: 'pem',
		}),
	).toString('base64')
const good = { keyId: 'key-1', privateKey: key() }
const other = { keyId: 'key-1', privateKey: key() }
const seconds = () => Math.floor(Date.now() / 1000)

const ask = (question: string) =>
	POST(
		new Request('https://www.example.test/api/signed-playback/check', {
			method: 'POST',
			body: question,
		}),
	)
const claimsOf = (token: string) =>
	JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString())

describe("checking the live server's signing key", () => {
	beforeEach(() => {
		vi.stubEnv('AIH_SIGNED_PLAYBACK_RESOURCES', '')
		vi.stubEnv('MUX_SIGNING_KEY_ID', good.keyId)
		vi.stubEnv('MUX_SIGNING_KEY_PRIVATE', good.privateKey)
	})

	it('answers the holder of the same key, before anything is switched on', async () => {
		const response = await ask(askServerCheck(['signed-1', 'signed-2'], good))
		expect(response.status).toBe(200)
		expect(response.headers.get('cache-control')).toBe('no-store')
		const { passes } = await response.json()
		expect(
			passes.map((some: object) =>
				Object.entries(some).map(([kind, pass]) => {
					const { sub, aud, min_resolution } = claimsOf(pass)
					return [kind, sub, aud, min_resolution]
				}),
			),
		).toEqual(
			['signed-1', 'signed-2'].map((id) => [
				['playback', id, 'v', '540p'],
				['playbackAllowing480p', id, 'v', '480p'],
				['thumbnail', id, 't', undefined],
				['storyboard', id, 's', undefined],
			]),
		)
	})

	it.each([
		['another key', () => askServerCheck(['signed-1'], other)],
		[
			'another key id',
			() => askServerCheck(['signed-1'], { ...good, keyId: 'key-2' }),
		],
		[
			'an old question',
			() => askServerCheck(['signed-1'], good, seconds() - 3600),
		],
		[
			"a viewer's own pass",
			() => mintPlaybackTokens({ playbackId: 'signed-1', ...good }).playback,
		],
		[
			'a question meant for someone else',
			() =>
				signWithMuxKey({
					claims: {
						aud: 'v',
						exp: seconds() + 60,
						playbackIds: ['signed-1'],
					},
					...good,
				}),
		],
		[
			'a question that never expires',
			() =>
				signWithMuxKey({
					claims: {
						aud: 'aih-signed-playback-check',
						exp: seconds() + 86_400,
						playbackIds: ['signed-1'],
					},
					...good,
				}),
		],
		['no question', () => ''],
		['nonsense', () => 'a.b.c'],
		['far too much', () => 'a'.repeat(200_000)],
	])('refuses %s', async (_, question) => {
		const response = await ask(question())
		expect(response.status).toBe(401)
		expect(await response.json()).toEqual({ error: 'Unauthorized' })
	})

	it.each(['MUX_SIGNING_KEY_ID', 'MUX_SIGNING_KEY_PRIVATE'])(
		'refuses without %s on the server',
		async (name) => {
			vi.stubEnv(name, '')
			expect((await ask(askServerCheck(['signed-1'], good))).status).toBe(401)
		},
	)

	it("gives the operator script a pass for each id, or the server's refusal", async () => {
		const fetch = vi.fn(async (_url: string | URL | Request, init?: object) =>
			ask(String((init as { body: string }).body)),
		) as unknown as typeof globalThis.fetch
		const asking = {
			fetch,
			server: 'https://www.example.test',
			playbackIds: ['signed-1', 'signed-2'],
		}
		const { passes } = await fetchServerPasses({ ...asking, ...good })
		expect(passes).toHaveLength(2)
		expect(await fetchServerPasses({ ...asking, ...other })).toEqual({
			status: 401,
			passes: null,
		})
	})

	it.each([
		['too few passes', (passes: object[]) => ({ passes: passes.slice(1) })],
		[
			'passes of another shape, from an older build',
			(passes: object[]) => ({ passes: passes.map(() => 'a.b.c') }),
		],
		['a web page', () => '<html>'],
	])('takes %s for no answer', async (_, spoil) => {
		const fetch = (async (_url: unknown, init: { body: string }) => {
			const { passes } = await (await ask(init.body)).json()
			return Response.json(spoil(passes))
		}) as unknown as typeof globalThis.fetch
		expect(
			await fetchServerPasses({
				fetch,
				server: 'https://www.example.test',
				playbackIds: ['signed-1', 'signed-2'],
				...good,
			}),
		).toEqual({ status: 200, passes: null })
	})
})
