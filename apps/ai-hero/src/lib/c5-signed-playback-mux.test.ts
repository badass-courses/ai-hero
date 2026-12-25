import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

import {
	createMuxSigning,
	OperatorError,
	spreadSample,
} from './c5-signed-playback-mux'

const pair = () => {
	const { privateKey, publicKey } = generateKeyPairSync('rsa', {
		modulusLength: 2048,
	})
	return {
		publicKey,
		secret: Buffer.from(
			privateKey.export({ type: 'pkcs8', format: 'pem' }),
		).toString('base64'),
	}
}
const account = pair()

/** Mux: one account, one signing key, and signed ids that check their pass. */
function setup({
	keyId = 'key-1',
	privateKey = account.secret,
	open = [] as string[],
	keyStatus,
}: {
	keyId?: string
	privateKey?: string
	/** Ids Mux plays without a pass. */
	open?: string[]
	keyStatus?: number
} = {}) {
	const fetch = vi.fn(async (input: string | URL | Request) => {
		const url = new URL(String(input))
		if (url.pathname.startsWith('/system/v1/signing-keys/'))
			return new Response('{}', {
				status: keyStatus ?? (url.pathname.endsWith('/key-1') ? 200 : 404),
			})
		const id = url.pathname.slice(1).replace('.m3u8', '')
		const [head, claims, signature] = (
			url.searchParams.get('token') ?? ''
		).split('.')
		const plays =
			open.includes(id) ||
			(signature !== undefined &&
				verify(
					'RSA-SHA256',
					Buffer.from(`${head}.${claims}`),
					createPublicKey(
						account.publicKey.export({ type: 'spki', format: 'pem' }),
					),
					Buffer.from(signature, 'base64url'),
				) &&
				JSON.parse(Buffer.from(claims!, 'base64url').toString()).sub === id)
		return plays ? new Response('#EXTM3U\n') : new Response('', { status: 403 })
	})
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

	it('catches the wrong private half, which only playing a video shows', async () => {
		const { mux, wait } = setup({ privateKey: pair().secret })
		await mux.assertKeyInAccount()
		await expect(mux.assertPlays('signed-1')).rejects.toThrow('refused a pass')
		expect(wait).toHaveBeenCalledTimes(4)
	})

	it('proves a signed id plays with a pass and not without', async () => {
		await expect(setup().mux.assertPlays('signed-1')).resolves.toBeUndefined()
		await expect(
			setup({ open: ['signed-1'] }).mux.assertPlays('signed-1'),
		).rejects.toThrow('without a pass')
	})

	it('counts a check and passes only when every video behaves', async () => {
		expect(await setup().mux.check(['signed-1', 'signed-2'])).toEqual({
			ok: true,
			checked: 2,
			playedWithPass: 2,
			refusedWithoutPass: 2,
		})
		expect(
			await setup({ open: ['signed-2'] }).mux.check(['signed-1', 'signed-2']),
		).toEqual({
			ok: false,
			checked: 2,
			playedWithPass: 2,
			refusedWithoutPass: 1,
		})
		expect((await setup().mux.check([])).ok).toBe(false)
	})

	it('samples across the whole list', () => {
		expect(spreadSample([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 5)).toEqual([
			0, 2, 4, 6, 8,
		])
		expect(spreadSample([1, 2], 5)).toEqual([1, 2])
	})
})
