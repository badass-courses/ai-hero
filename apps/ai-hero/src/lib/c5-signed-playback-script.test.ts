import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SQL } from 'drizzle-orm'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	unchangedSinceInventory,
	type C5PlaybackRow,
} from './c5-signed-playback-inventory'

/**
 * The operator script itself: that it asks the right questions, about every
 * video, and acts on the answers. What Mux and the server say is made up here;
 * the modules that ask them have their own tests.
 */
const mocks = vi.hoisted(() => ({
	calls: [] as string[],
	rows: [] as unknown[],
	where: null as unknown,
	stored: null as unknown,
	check: vi.fn(),
	assertKeyInAccount: vi.fn(),
	assertPlays: vi.fn(),
	getSignedIds: vi.fn(),
	createSignedId: vi.fn(),
	fetchServerPasses: vi.fn(),
	closeDatabasePool: vi.fn(),
}))
const noted =
	(name: 'check' | 'assertKeyInAccount' | 'getSignedIds' | 'createSignedId') =>
	(...args: unknown[]) => {
		mocks.calls.push(name)
		return mocks[name](...args)
	}

vi.mock('./c5-signed-playback-mux', async (original) => ({
	...(await original<typeof import('./c5-signed-playback-mux')>()),
	createMuxSigning: () => ({
		check: noted('check'),
		assertKeyInAccount: noted('assertKeyInAccount'),
		assertPlays: mocks.assertPlays,
		getSignedIds: noted('getSignedIds'),
		createSignedId: noted('createSignedId'),
	}),
}))
vi.mock('./signed-playback-server-check', () => ({
	fetchServerPasses: mocks.fetchServerPasses,
}))
vi.mock('../db/client', () => ({
	closeDatabasePool: mocks.closeDatabasePool,
	db: {
		execute: async () => ({ rows: mocks.rows }),
		update: () => ({
			set: () => ({
				where: async (condition: unknown) => {
					mocks.calls.push('write')
					mocks.where = condition
				},
			}),
		}),
		select: () => ({
			from: () => ({ where: async () => [{ fields: mocks.stored }] }),
		}),
	},
}))

const row = (n: number, override = {}): C5PlaybackRow => ({
	resourceId: `video-${n}`,
	lessonId: `lesson-${n}`,
	workshopId: 'workshop-1',
	assetId: `asset-${n}`,
	publicPlaybackId: `public-${n}`,
	signedPlaybackId: `signed-${n}`,
	signedPlaybackAssetId: `asset-${n}`,
	...override,
})
const unsigned = { signedPlaybackId: null, signedPlaybackAssetId: null }
const passes = (name: string) => ({
	playback: name,
	playbackAllowing480p: name,
	thumbnail: name,
	storyboard: name,
})

let folder: string
let printed: string[]
const argv = process.argv

/** Run the script as the shell does. Returns its exit code. */
async function run(...args: string[]) {
	process.argv = ['node', 'c5-signed-playback-ids.ts', ...args]
	process.exitCode = undefined
	vi.resetModules()
	try {
		await (
			await import('../../scripts/c5-signed-playback-ids')
		).finished
		return process.exitCode ?? 0
	} finally {
		process.exitCode = undefined
	}
}
const lastJson = () =>
	JSON.parse(printed.findLast((line) => line.startsWith('{'))!)

describe('the operator script', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.calls = []
		mocks.where = null
		mocks.rows = [row(1), row(2, unsigned), row(3)]
		mocks.assertKeyInAccount.mockResolvedValue(undefined)
		mocks.check.mockResolvedValue({ ok: true, problems: new Map() })
		mocks.fetchServerPasses.mockResolvedValue({
			status: 200,
			passes: [passes('from-server-1'), passes('from-server-3')],
		})
		folder = mkdtempSync(join(tmpdir(), 'c5-script-'))
		printed = []
		for (const method of ['log', 'error'] as const)
			vi.spyOn(console, method).mockImplementation(
				(...said: unknown[]) => void printed.push(said.join(' ')),
			)
		for (const name of [
			'DATABASE_URL',
			'MUX_ACCESS_TOKEN_ID',
			'MUX_SECRET_KEY',
			'MUX_SIGNING_KEY_ID',
			'MUX_SIGNING_KEY_PRIVATE',
		])
			vi.stubEnv(name, `${name}-value`)
	})
	afterEach(() => {
		process.argv = argv
		vi.unstubAllEnvs()
		vi.restoreAllMocks()
		rmSync(folder, { recursive: true, force: true })
	})

	it('only looks by default', async () => {
		expect(await run()).toBe(0)
		expect(mocks.calls).toEqual([])
		expect(lastJson()).toMatchObject({ dryRun: true, videos: 3 })
		expect(mocks.closeDatabasePool).toHaveBeenCalledTimes(1)
	})

	describe('--check', () => {
		it("checks every video, signed or not, with the server's own passes", async () => {
			expect(await run('--check')).toBe(0)
			expect(mocks.fetchServerPasses).toHaveBeenCalledWith(
				expect.objectContaining({
					server: 'https://www.aihero.dev',
					playbackIds: ['signed-1', 'signed-3'],
				}),
			)
			expect(mocks.check.mock.calls).toEqual([
				[
					mocks.rows,
					new Map([
						['signed-1', passes('from-server-1')],
						['signed-3', passes('from-server-3')],
					]),
				],
			])
			expect(lastJson()).toEqual({ ok: true, videos: 3, good: 3 })
		})

		it('fails, and names each bad video, when any is bad', async () => {
			mocks.check.mockResolvedValue({
				ok: false,
				problems: new Map([['video-2', ['not_signed']]]),
			})
			expect(await run('--check')).toBe(1)
			expect(printed).toContain(
				JSON.stringify({ resourceId: 'video-2', problems: ['not_signed'] }),
			)
			expect(lastJson()).toEqual({ ok: false, videos: 3, good: 2 })
		})

		it('has no passes to show when the server gives none', async () => {
			mocks.fetchServerPasses.mockResolvedValue({ status: 401, passes: null })
			await run('--check')
			expect(mocks.check.mock.lastCall![1]).toEqual(new Map())
			expect(printed.join('\n')).toContain('gave no passes (HTTP 401)')
		})

		it('never writes', async () => {
			await run('--check')
			expect(mocks.calls).toEqual(['assertKeyInAccount', 'check'])
		})
	})

	it.each([['--check'], ['--allow-write']])(
		'%s stops at once if the key is not in the account',
		async (mode) => {
			const { OperatorError } = await import('./c5-signed-playback-mux')
			mocks.assertKeyInAccount.mockRejectedValue(new OperatorError('no key'))
			expect(await run(mode, '--snapshot', join(folder, 'a.jsonl'))).toBe(1)
			expect(mocks.calls).toEqual(['assertKeyInAccount'])
		},
	)

	describe('--allow-write', () => {
		beforeEach(() => {
			mocks.getSignedIds.mockImplementation(async (assetId: string) =>
				assetId === 'asset-2' ? [] : [assetId.replace('asset', 'signed')],
			)
			mocks.createSignedId.mockResolvedValue('signed-new')
			mocks.stored = {
				muxSignedPlaybackId: 'signed-new',
				muxSignedPlaybackAssetId: 'asset-2',
			}
		})

		it('writes only to a video that is still what it read', async () => {
			const snapshot = join(folder, 'run.jsonl')
			expect(await run('--allow-write', '--snapshot', snapshot)).toBe(0)
			expect(mocks.calls).toEqual([
				'assertKeyInAccount',
				'getSignedIds',
				'getSignedIds',
				'createSignedId',
				'write',
				'getSignedIds',
			])
			const asSql = (condition: unknown) =>
				new MySqlDialect().sqlToQuery(condition as SQL)
			expect(asSql(mocks.where)).toEqual(
				asSql(unchangedSinceInventory(row(2, unsigned))),
			)
			expect(lastJson()).toEqual({ stored: 1 })
			expect(statSync(snapshot).mode & 0o777).toBe(0o600)
			expect(readFileSync(snapshot, 'utf8')).toContain('"phase":"stored"')
		})

		it('stops when the video changed under it, so nothing was stored', async () => {
			mocks.stored = { muxSignedPlaybackId: null }
			const snapshot = join(folder, 'run.jsonl')
			expect(await run('--allow-write', '--snapshot', snapshot)).toBe(1)
			expect(printed.join('\n')).toContain('readback failed')
		})
	})

	it('prints nothing about an error it did not write', async () => {
		mocks.check.mockRejectedValue(new Error('mysql://user:secret@host'))
		expect(await run('--check')).toBe(1)
		expect(printed.join('\n')).not.toContain('secret@')
	})

	it.each([
		[['--check', '--allow-write']],
		[['--check', '--server', 'http://www.example.test']],
		[['--wrong']],
	])('refuses %j', async (args) => {
		expect(await run(...args)).toBe(1)
		expect(mocks.calls).toEqual([])
	})
})
