import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'

import { parseIds, runRehomeBatch } from './purchase-owner-rehome-batch'
import { runRehomeCli, type RehomeCliDatabase } from './purchase-owner-rehome-cli'

const run = promisify(execFile)

describe('runRehomeBatch', () => {
	it('counts every outcome and a thrown failure, never rethrows', async () => {
		const outcomes: Record<string, () => Promise<any>> = {
			a: async () => ({ status: 'written', contactIds: ['c'], summary: {} }),
			b: async () => ({ status: 'would-write', contactIds: ['c'] }),
			c: async () => ({ status: 'skipped', reason: 'already-recorded' }),
			d: async () => ({ status: 'skipped', reason: 'no-contact' }),
			e: async () => ({ status: 'skipped', reason: 'no-owner' }),
			f: async () => {
				throw new Error('boom')
			},
		}
		const counts = await runRehomeBatch(Object.keys(outcomes), (id) => outcomes[id]!())
		expect(counts).toEqual({
			requested: 6,
			written: 1,
			wouldWrite: 1,
			wouldCreate: 0,
			requestedRehomes: 0,
			skippedAlreadyRecorded: 1,
			skippedNoContact: 1,
			skippedOther: 1,
			errors: 1,
		})
	})

	it('parses plain and jsonl ids, deduplicated', () => {
		expect(parseIds('p1\n{"purchaseId":"p2"}\n\np1\n')).toEqual(['p1', 'p2'])
	})
})

describe('scripts/rehome-purchase-recorded.ts', () => {
	const dir = mkdtempSync(join(tmpdir(), 'rehome-script-'))
	const idsFile = join(dir, 'ids.txt')
	writeFileSync(idsFile, 'secret-purchase-id-1\nsecret-purchase-id-2\n')
	const exec = (args: string[], env: Record<string, string>) =>
		run('pnpm', ['exec', 'tsx', 'scripts/rehome-purchase-recorded.ts', ...args], <object>{
			env: { PATH: process.env.PATH!, HOME: process.env.HOME!, ...env },
		}).then(
			(r) => ({ code: 0, out: r.stdout }),
			(e: { code?: number; stdout?: string }) => ({ code: e.code ?? 1, out: e.stdout ?? '' }),
		)

	it('refuses a primary target on a dry run, exits nonzero, prints counts only', async () => {
		const r = await exec([`--ids-file=${idsFile}`], { REPLAY_BACKFILL_TARGET: 'primary' })
		expect(r.code).not.toBe(0)
		expect(r.out).not.toContain('secret-purchase-id')
		expect(JSON.parse(r.out.trim().split('\n').pop()!)).toMatchObject({ apply: 0, errors: 1 })
	}, 60_000)

	it('refuses --apply against a replica target', async () => {
		const r = await exec([`--ids-file=${idsFile}`, '--apply'], { REPLAY_BACKFILL_TARGET: 'replica' })
		expect(r.code).not.toBe(0)
		expect(JSON.parse(r.out.trim().split('\n').pop()!)).toMatchObject({ apply: 1, errors: 1 })
	}, 60_000)

	it('defaults to a dry run: --apply is required to write', async () => {
		const r = await exec([`--ids-file=${idsFile}`], {})
		// No database is configured here: it fails closed, still as a dry run.
		expect(JSON.parse(r.out.trim().split('\n').pop()!)).toMatchObject({ apply: 0 })
		expect(r.out).not.toContain('secret-purchase-id')
	}, 60_000)
})

describe('runRehomeCli guards (injected database)', () => {
	const written = { status: 'written', contactIds: ['c'], summary: {} } as never
	const open = (over: Partial<RehomeCliDatabase> = {}) => {
		const preview = vi.fn(async () => written)
		const requestRehome = vi.fn(async () => ({ status: 'requested' as const }))
		const db: RehomeCliDatabase = {
			serverMode: async () => ({ readOnly: 1, superReadOnly: 1 }),
			preview,
			requestRehome,
			close: async () => undefined,
			...over,
		}
		return { db, rehome: preview, requestRehome }
	}
	const run = (argv: string[], env: Record<string, string>, db: RehomeCliDatabase) =>
		runRehomeCli({
			argv: ['--ids-file=ids', ...argv],
			env,
			readFile: () => 'a\nb\n',
			openDatabase: async () => db,
		})

	it('rejects a writable server on a dry run, before reading any purchase', async () => {
		const { db, rehome } = open({ serverMode: async () => ({ readOnly: 0, superReadOnly: 0 }) })
		const r = await run([], {}, db)
		expect(r.exitCode).toBe(1)
		expect(rehome).not.toHaveBeenCalled()
	})

	it('rejects a read-only server on --apply', async () => {
		const { db, rehome } = open()
		const r = await run(['--apply'], { REPLAY_BACKFILL_TARGET: 'primary' }, db)
		expect(r.exitCode).toBe(1)
		expect(rehome).not.toHaveBeenCalled()
	})

	it('rejects a server that cannot prove its mode', async () => {
		const { db, rehome } = open({ serverMode: async () => undefined })
		expect((await run([], {}, db)).exitCode).toBe(1)
		expect(rehome).not.toHaveBeenCalled()
	})

	it('runs as a dry run by default and passes dryRun true', async () => {
		const { db, rehome } = open()
		const r = await run([], {}, db)
		expect(r).toMatchObject({ apply: 0, exitCode: 0 })
		expect(rehome).toHaveBeenCalledWith('a')
	})

	it('writes only with --apply on a primary', async () => {
		const { db, rehome, requestRehome } = open({
			serverMode: async () => ({ readOnly: 0, superReadOnly: 0 }),
		})
		const r = await run(['--apply'], { REPLAY_BACKFILL_TARGET: 'primary' }, db)
		expect(r).toMatchObject({ apply: 1, exitCode: 0 })
		// --apply never writes in-process: it requests, and Inngest writes.
		expect(requestRehome).toHaveBeenCalledWith('a')
		expect(rehome).not.toHaveBeenCalled()
		expect(r.counts.requestedRehomes).toBe(2)
	})

	it('exits nonzero after a forced per-purchase failure, still processing the rest', async () => {
		const rehome = vi.fn(async (id: string) => {
			if (id === 'a') throw new Error('forced')
			return written
		})
		const { db } = open({ preview: rehome })
		const r = await run([], {}, db)
		expect(r.exitCode).toBe(1)
		expect(r.counts).toMatchObject({ requested: 2, errors: 1, written: 1 })
	})
})
