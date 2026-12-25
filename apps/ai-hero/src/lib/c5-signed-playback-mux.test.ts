import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

import { createMuxSigning, OperatorError } from './c5-signed-playback-mux'
import { mintPlaybackTokens } from './signed-playback'

const pair = () => {
	const { privateKey, publicKey } = generateKeyPairSync('rsa', {
		modulusLength: 2048,
	})
	return {
		publicKey: createPublicKey(
			publicKey.export({ type: 'spki', format: 'pem' }),
		),
		secret: Buffer.from(
			privateKey.export({ type: 'pkcs8', format: 'pem' }),
		).toString('base64'),
	}
}
const account = pair()
const other = pair()

type Broken =
	| 'master'
	| 'quality'
	| 'segment'
	| '480p'
	| 'poster'
	| 'storyboard'

const claimsOf = (token: string) =>
	JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString())

/**
 * Mux: one account with one signing key. Asset `asset-n` has ids `signed-n` and
 * `public-n`. Signed ids check their pass on every request.
 */
function setup({
	keyId = 'key-1',
	privateKey = account.secret,
	open = [] as string[],
	broken = {} as Record<string, Broken>,
	keyStatus,
	busy = 0,
	unreachable = () => false,
}: {
	keyId?: string
	privateKey?: string
	/** Signed ids Mux plays without a pass. */
	open?: string[]
	/** What Mux cannot serve, by playback id. */
	broken?: Record<string, Broken>
	keyStatus?: number
	/** How many calls to answer with "too many requests" first. */
	busy?: number
	/** Requests that never get an answer. */
	unreachable?: (url: URL) => boolean
} = {}) {
	const mayPlay = (id: string, token: string, aud: string) => {
		if (!id.startsWith('signed-') || open.includes(id)) return true
		const [head, claims, signature] = token.split('.')
		return (
			signature !== undefined &&
			verify(
				'RSA-SHA256',
				Buffer.from(`${head}.${claims}`),
				account.publicKey,
				Buffer.from(signature, 'base64url'),
			) &&
			claimsOf(token).sub === id &&
			claimsOf(token).aud === aud
		)
	}
	const json = (body: object, status = 200) =>
		new Response(JSON.stringify(body), { status })
	const fetch = vi.fn(
		async (input: string | URL | Request, init?: RequestInit) => {
			const url = new URL(String(input))
			if (unreachable(url)) throw new TypeError('fetch failed')
			if (url.hostname === 'api.mux.com') {
				if (busy-- > 0) return json({}, 429)
				if (url.pathname.startsWith('/system/v1/signing-keys/'))
					return json(
						{},
						keyStatus ?? (url.pathname.endsWith('/key-1') ? 200 : 404),
					)
				const n = url.pathname.split('/')[4]!.replace('asset-', '')
				if (init?.method === 'POST')
					return json({
						data: { id: 'new-id', ...JSON.parse(String(init.body)) },
					})
				return json({
					data: {
						playback_ids: [
							{ id: `public-${n}`, policy: 'public' },
							{ id: `signed-${n}`, policy: 'signed' },
						],
					},
				})
			}
			const [, first, file] = url.pathname.split('/')
			const id = first!.replace('.m3u8', '')
			const token = url.searchParams.get('token') ?? ''
			const step: Broken =
				url.hostname === 'image.mux.com'
					? file === 'storyboard.vtt'
						? 'storyboard'
						: 'poster'
					: !file
						? 'master'
						: file.endsWith('.m3u8')
							? 'quality'
							: 'segment'
			const aud = { poster: 't', storyboard: 's' }[step as string] ?? 'v'
			if (!mayPlay(id, token, aud)) return new Response('', { status: 403 })
			if (
				broken[id] === step ||
				(broken[id] === '480p' &&
					token &&
					claimsOf(token).min_resolution === '480p')
			)
				return new Response('', { status: 500 })
			if (aud !== 'v') return new Response('image')
			if (step === 'master')
				return new Response(
					`#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,URI="${id}/subs.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1\n${id}/540p.m3u8${url.search}\n`,
				)
			if (step === 'quality')
				return new Response(`#EXTM3U\n#EXTINF:4,\n0.ts${url.search}\n`)
			return new Response('video')
		},
	)
	const wait = vi.fn(async () => {})
	return {
		fetch,
		wait,
		mux: createMuxSigning({
			fetch: fetch as unknown as typeof globalThis.fetch,
			accessTokenId: 'access-id',
			secretKey: 'access-secret',
			keyId,
			privateKey,
			wait,
		}),
	}
}

const row = (n: number, override = {}) => ({
	resourceId: `video-${n}`,
	lessonId: `lesson-${n}`,
	workshopId: 'workshop-1',
	assetId: `asset-${n}`,
	publicPlaybackId: `public-${n}`,
	signedPlaybackId: `signed-${n}`,
	signedPlaybackAssetId: `asset-${n}`,
	...override,
})
/** What the live server hands back, with the key it holds. */
const serverPasses = (rows: ReturnType<typeof row>[], key = account.secret) =>
	new Map(
		rows.map(({ signedPlaybackId }) => [
			signedPlaybackId,
			mintPlaybackTokens({
				playbackId: signedPlaybackId,
				keyId: 'key-1',
				privateKey: key,
			}),
		]),
	)

describe('the operator script and Mux', () => {
	it('accepts a key from the account', async () => {
		await expect(setup().mux.assertKeyInAccount()).resolves.toBeUndefined()
	})

	it.each([
		['is from another account', { keyId: 'key-2' }, 'not a signing key'],
		['cannot be looked up', { keyStatus: 403 }, 'HTTP 403'],
		['is not a key', { privateKey: 'bm90IGEga2V5' }, 'not a usable key'],
	])('refuses to run when the key %s', async (_, options, message) => {
		const failure = await setup(options)
			.mux.assertKeyInAccount()
			.catch((error: Error) => error)
		expect(failure).toBeInstanceOf(OperatorError)
		expect((failure as Error).message).toContain(message)
		expect((failure as Error).message).not.toContain('access-secret')
	})

	it('creates signed ids, never open ones', async () => {
		const { mux, fetch } = setup()
		await expect(mux.createSignedId('asset-9')).resolves.toBe('new-id')
		const [url, init] = fetch.mock.calls[0]!
		expect(String(url)).toBe(
			'https://api.mux.com/video/v1/assets/asset-9/playback-ids',
		)
		expect(JSON.parse(String(init!.body))).toEqual({ policy: 'signed' })
	})

	it('will not keep an open id if Mux makes one anyway', async () => {
		const { mux, fetch } = setup()
		fetch.mockResolvedValueOnce(
			new Response(
				JSON.stringify({ data: { id: 'new-id', policy: 'public' } }),
			),
		)
		await expect(mux.createSignedId('asset-9')).rejects.toThrow('signed')
	})

	it('waits when Mux says it is asked too often', async () => {
		const { mux, wait } = setup({ busy: 3 })
		await expect(mux.getSignedIds('asset-1')).resolves.toEqual(['signed-1'])
		expect(wait).toHaveBeenCalledTimes(3)
		await expect(
			setup({ busy: 99 }).mux.getSignedIds('asset-1'),
		).rejects.toThrow('HTTP 429')
	})

	it('catches the wrong private half, which only playing a video shows', async () => {
		const { mux, wait } = setup({ privateKey: other.secret })
		await mux.assertKeyInAccount()
		await expect(mux.assertPlays('signed-1')).rejects.toThrow('refused a pass')
		expect(wait).toHaveBeenCalledTimes(5)
	})

	it('says so when Mux cannot be reached to test an id', async () => {
		const { mux } = setup({
			unreachable: (url) => url.hostname === 'stream.mux.com',
		})
		await expect(mux.assertPlays('signed-1')).rejects.toThrow(
			'Could not reach Mux',
		)
	})

	it('proves a signed id plays with a pass and not without', async () => {
		await expect(setup().mux.assertPlays('signed-1')).resolves.toBeUndefined()
		await expect(
			setup({ open: ['signed-1'] }).mux.assertPlays('signed-1'),
		).rejects.toThrow('without a pass')
	})
})

describe('checking the whole course', () => {
	const rows = Array.from({ length: 12 }, (_, i) => row(i + 1))

	it('passes when every video is right', async () => {
		const { mux } = setup()
		expect(await mux.check(rows, serverPasses(rows))).toEqual({
			ok: true,
			problems: new Map(),
		})
	})

	it('fails with nothing to check', async () => {
		expect((await setup().mux.check([], new Map())).ok).toBe(false)
	})

	it.each([
		['is not signed', { signedPlaybackId: null }, 'not_signed'],
		[
			'is signed for an asset it no longer has',
			{ signedPlaybackAssetId: 'asset-old' },
			'not_signed',
		],
		[
			"carries another video's signed id",
			{ signedPlaybackId: 'signed-2' },
			'another_videos_id',
		],
		[
			"falls back to another video's public id",
			{ publicPlaybackId: 'public-2' },
			'another_videos_public_id',
		],
		[
			'has its signed id as its public one',
			{ publicPlaybackId: 'signed-8' },
			'public_id_dead',
		],
	])('fails when one video in twelve %s', async (_, override, problem) => {
		const mixed = rows.map((r, i) => (i === 7 ? row(8, override) : r))
		const { ok, problems } = await setup().mux.check(mixed, serverPasses(rows))
		expect(ok).toBe(false)
		expect(problems).toEqual(new Map([['video-8', [problem]]]))
	})

	it.each(['master', 'quality', 'segment'] as const)(
		'fails when the %s of one video will not load',
		async (step) => {
			const { mux } = setup({ broken: { 'signed-3': step } })
			const { ok, problems } = await mux.check(rows, serverPasses(rows))
			expect(ok).toBe(false)
			expect(problems.get('video-3')).toEqual(
				expect.arrayContaining([
					'no_play_with_operator_pass',
					'no_play_with_server_pass',
				]),
			)
			expect(problems.size).toBe(1)
		},
	)

	it.each(['480p', 'poster', 'storyboard'] as const)(
		'fails when the %s pass of one video does not work',
		async (what) => {
			const { mux } = setup({ broken: { 'signed-3': what } })
			const { ok, problems } = await mux.check(rows, serverPasses(rows))
			expect(ok).toBe(false)
			expect(problems).toEqual(
				new Map([
					[
						'video-3',
						[`no_${what}_with_operator_pass`, `no_${what}_with_server_pass`],
					],
				]),
			)
		},
	)

	it.each([
		['stream.mux.com', '/signed-6'],
		['stream.mux.com', '/public-6'],
		['image.mux.com', '/signed-6'],
	])('never passes a video when %s%s cannot be reached', async (host, path) => {
		const { mux } = setup({
			unreachable: (url) =>
				url.hostname === host && url.pathname.startsWith(path),
		})
		const { ok, problems } = await mux.check(rows, serverPasses(rows))
		expect(ok).toBe(false)
		expect(problems).toEqual(new Map([['video-6', ['mux_unreachable']]]))
	})

	it('passes nothing when Mux is down altogether', async () => {
		const { mux } = setup({ unreachable: () => true })
		const { ok, problems } = await mux.check(rows, serverPasses(rows))
		expect(ok).toBe(false)
		expect([...problems.values()]).toEqual(rows.map(() => ['mux_unreachable']))
	})

	it('fails when the live server holds another key, or none', async () => {
		const { mux } = setup()
		for (const passes of [serverPasses(rows, other.secret), new Map()]) {
			const { ok, problems } = await mux.check(rows, passes)
			expect(ok).toBe(false)
			expect([...problems.values()]).toEqual(
				rows.map(() => ['no_play_with_server_pass']),
			)
		}
	})

	it('fails when a video plays without a pass, or its public id is dead', async () => {
		const { mux } = setup({
			open: ['signed-4'],
			broken: { 'public-5': 'segment' },
		})
		const { problems } = await mux.check(rows, serverPasses(rows))
		expect(problems).toEqual(
			new Map([
				['video-4', ['plays_without_pass']],
				['video-5', ['public_id_dead']],
			]),
		)
	})
})
