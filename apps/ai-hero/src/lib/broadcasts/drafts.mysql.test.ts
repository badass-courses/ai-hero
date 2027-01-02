import { readFileSync } from 'node:fs'
import { openHost } from '@rat-stack/broadcast-drafts'
import { checkClock, runSuite } from '@rat-stack/broadcast-drafts/conformance'
import { Effect } from 'effect'
import { createPool, type Pool } from 'mysql2/promise'
import { beforeAll, afterAll, it, describe, expect, vi } from 'vitest'
import { createBroadcastService } from './drafts'
import type { ListWindow } from './reader'
import type { Broadcast } from './schema'
import { mysqlStorage, rows } from './mysql'

const uri = process.env.DATABASE_TEST_MYSQL_URL
describe.skipIf(!uri)('broadcast storage', () => {
	let first: Pool, second: Pool
	beforeAll(async () => {
		if (!uri || new URL(uri).pathname !== '/broadcast_test')
			throw new Error('Use a fresh broadcast_test database')
		first = createPool({ uri, connectionLimit: 2 })
		second = createPool({ uri, connectionLimit: 2 })
		const sql = readFileSync(
			new URL(
				'../../db/migrations/20270102_ai_hero_broadcasts.sql',
				import.meta.url,
			),
			'utf8',
		)
		for (const statement of sql.split(';'))
			if (statement.trim()) await first.query(statement)
	})
	afterAll(async () => {
		await Promise.all([first?.end(), second?.end()])
	})
	it('checks every connection against the host clock', async () => {
		for (const pool of [first, second]) {
			const connections = await Promise.all([
				pool.getConnection(),
				pool.getConnection(),
			])
			for (const db of connections)
				await Effect.runPromise(
					checkClock(
						mysqlStorage(async () => db),
						Effect.sync(Date.now),
					),
				)
		}
	})
	it('restarts decide on deadlock and samples time on the locked connection', async () => {
		let attempts = 0,
			connections = 0
		const storage = mysqlStorage(async () => {
			connections++
			return first.getConnection()
		})
		const sentinel = new Error('abort after retry')
		await expect(
			Effect.runPromise(
				storage.transact('lock', 'retry', () =>
					Effect.gen(function* () {
						yield* storage.now
						attempts++
						return yield* Effect.die(
							attempts === 1
								? Object.assign(new Error('deadlock'), {
										code: 'ER_LOCK_DEADLOCK',
									})
								: sentinel,
						)
					}),
				),
			),
		).rejects.toThrow('abort after retry')
		expect([attempts, connections]).toEqual([2, 2])
		expect(await Effect.runPromise(storage.ids)).not.toContain('lock')
	})
	it('runs the host suite across independent pools', async () => {
		const cases = await Effect.runPromise(
			Effect.scoped(
				runSuite((ports, now) =>
					Effect.gen(function* () {
						for (const table of ['Notice', 'Receipt', 'Event', 'Draft'])
							yield* Effect.promise(() =>
								first.query(`DELETE FROM AI_Broadcast${table}`),
							)
						const connect = (pool: Pool) =>
							openHost(
								{ ...mysqlStorage(() => pool.getConnection()), now },
								ports,
							)
						return [yield* connect(first), yield* connect(second)] as const
					}),
				),
			),
		)
		expect(cases.length).toBeGreaterThan(0)
	}, 180000)
	it('copies archived text, preserves versions and serializes competing saves', async () => {
		const caller = { principal: 'writer', author: 'owner' }
		const at = '2020-01-01T00:00:00.000Z'
		const old: Broadcast = {
			kind: 'broadcast',
			id: 'kit-1',
			status: 'sent',
			origin: 'kit',
			subject: 'a',
			preview: 'b',
			body: 'c',
			label: 'd',
			version: 1,
			readOnly: true,
			createdAt: at,
			updatedAt: at,
			updatedBy: 'provider',
			reasons: [],
			audience: null,
			sender: null,
			scheduledFor: null,
			delivery: null,
			links: { admin: 'https://example.org' },
		}
		const { body, reasons, ...summary } = old
		const archive = {
			async get(id: string) {
				return id === old.id ? old : null
			},
			async list({ before }: ListWindow) {
				return !before || before.updatedAt > summary.updatedAt ? [summary] : []
			},
			async versions() {
				return null
			},
			async version() {
				return null
			},
			async results() {
				return null
			},
		}
		const service = createBroadcastService(() => first.getConnection(), archive)
		await expect(
			service.mutate(caller, {
				op: 'edit',
				id: old.id,
				version: 1,
				input: { label: '' },
			}),
		).rejects.toMatchObject({ status: 422, code: 'read-only' })
		const create = { op: 'create', input: { from: { id: old.id } } } as const
		const original = await service.mutate(caller, create, 'start')
		const { id } = original
		expect(original).toMatchObject({
			body,
			subject: 'a',
			version: 1,
			origin: 'site',
			status: 'editing',
			readOnly: false,
		})
		expect(await service.get('site-' + id.slice(5).toUpperCase())).toBeNull()
		expect(await service.get(id)).toEqual(original)
		const edit = {
			op: 'edit',
			id,
			version: 1,
			input: { subject: 'e' },
		} as const
		await expect(
			service.mutate(caller, { op: 'restore', id, version: 1 }),
		).rejects.toMatchObject({ status: 422, code: 'wrong-status' })
		// The snapshot is updated before the event insert. Force that insert to fail.
		await first.execute(
			"INSERT INTO AI_BroadcastEvent (draft,seq,payload) VALUES (?,2,'{}')",
			[id],
		)
		await expect(service.mutate(caller, edit, 'Write')).rejects.toMatchObject({
			code: 'ER_DUP_ENTRY',
		})
		expect(await service.get(id)).toEqual(original)
		await first.execute(
			'DELETE FROM AI_BroadcastEvent WHERE draft=? AND seq=2',
			[id],
		)
		const saved = await service.mutate(caller, edit, 'Write')
		expect(saved).toMatchObject({
			body,
			preview: 'b',
			label: 'd',
			subject: 'e',
			version: 2,
		})
		expect(await service.mutate(caller, create, 'start')).toEqual(original)
		await expect(
			service.mutate(caller, { ...edit, input: { preview: 'b' } }, 'Write'),
		).rejects.toMatchObject({ status: 409, code: 'key-reused' })
		await expect(service.mutate(caller, edit, 'write')).rejects.toMatchObject({
			status: 409,
			code: 'stale-version',
			currentVersion: 2,
		})
		const results = await Promise.allSettled(
			['x', 'y'].map((label) =>
				service.mutate(caller, { ...edit, version: 2, input: { label } }),
			),
		)
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
		expect(results.find((r) => r.status === 'rejected')).toMatchObject({
			reason: { code: 'stale-version', currentVersion: 3 },
		})
		expect(await service.mutate(caller, edit, 'Write')).toEqual(saved)
		expect((await service.versions(id))?.map((v) => v.version)).toEqual([
			3, 2, 1,
		])
		expect(await service.version(id, 1)).toMatchObject({
			subject: 'a',
			createdBy: 'owner',
		})
		expect(
			await service.mutate(caller, {
				op: 'discard',
				id,
				version: 3,
				endsApproval: false,
			}),
		).toMatchObject({ status: 'discarded' })
		expect(
			await service.mutate(caller, { op: 'restore', id, version: 3 }),
		).toMatchObject({ status: 'editing', version: 3 })
		const page = await service.list({ limit: 1 })
		expect(page.broadcasts[0]?.id).toBe(id)
		expect(page.broadcasts[0]).not.toHaveProperty('body')
		expect(
			(await service.list({ limit: 1, cursor: page.nextCursor! })).broadcasts[0]
				?.id,
		).toBe(old.id)
		expect(
			(await service.list({ limit: 25, origin: 'site', status: 'editing' }))
				.broadcasts,
		).toHaveLength(1)
		expect(
			(await service.list({ limit: 25, status: 'sent' })).broadcasts,
		).toEqual([summary])
		const copy = await service.mutate(caller, {
			op: 'create',
			input: { from: { id, version: 1 }, label: 'v1' },
		})
		expect(copy).toMatchObject({ subject: 'a', label: 'v1', version: 1 })
		expect(
			(await service.mutate({ ...caller, principal: 'other' }, create, 'start'))
				.id,
		).not.toBe(id)
		const request = {
			op: 'create',
			input: { subject: '', body: '🟢'.repeat(50000) },
		} as const
		const [one, two] = await Promise.all([
			service.mutate(caller, request, 'repeat'),
			service.mutate(caller, request, 'repeat'),
		])
		expect(one).toEqual(two)
		expect(await service.versions(one.id)).toHaveLength(1)
		// Make two equal times and put the archive between the newest and oldest drafts.
		const tied = [id, copy.id].sort().reverse()
		for (const item of [original, copy, one]) {
			const updatedAt = isoForTest(item.id === one.id ? -1 : 1)
			const { body: _, reasons: __, ...entry } = item
			await first.execute(
				'UPDATE AI_BroadcastDraft SET updatedAt=?,summary=? WHERE id=?',
				[
					Date.parse(updatedAt),
					JSON.stringify({ ...entry, updatedAt }),
					item.id,
				],
			)
		}
		function isoForTest(offset: number) {
			return new Date(Date.parse(at) + offset).toISOString()
		}
		const db = await first.getConnection()
		const execute = vi.spyOn(db, 'execute')
		const probe = createBroadcastService(async () => db, archive)
		const middle = await probe.list({
			limit: 2,
			cursor: Buffer.from(
				JSON.stringify({ id: 'z', updatedAt: isoForTest(2) }),
			).toString('base64url'),
		})
		const statement = execute.mock.calls[0]?.[0]
		execute.mockRestore()
		expect(typeof statement === 'string' ? statement : statement?.sql).toMatch(
			/ORDER BY updatedAt DESC,id DESC LIMIT 3$/,
		)
		expect(middle.broadcasts.map((b) => b.id)).toEqual(tied)
		expect(middle.nextCursor).toBeTruthy()
		const withinTie = await service.list({
			limit: 1,
			cursor: Buffer.from(
				JSON.stringify({ id: tied[0], updatedAt: isoForTest(1) }),
			).toString('base64url'),
		})
		expect(withinTie.broadcasts[0]?.id).toBe(tied[1])
		const last = await service.list({ limit: 2, cursor: middle.nextCursor! })
		expect(last.broadcasts.map((b) => b.id)).toEqual([old.id, one.id])
		expect(last.nextCursor).toBeNull()
		const race = await Promise.allSettled(
			['1', '2'].map((subject) =>
				service.mutate(
					caller,
					{ op: 'create', input: { subject } },
					'conflict',
				),
			),
		)
		expect(race.find((item) => item.status === 'rejected')).toMatchObject({
			reason: { status: 409, code: 'key-reused' },
		})
	})
	it('refuses a save that would overflow the history without advancing the draft', async () => {
		const service = createBroadcastService(() => first.getConnection(), {
			get: vi.fn(),
			list: vi.fn(),
			versions: vi.fn(),
			version: vi.fn(),
			results: vi.fn(),
		})
		const caller = { principal: 'writer', author: 'owner' }
		const { id } = await service.mutate(caller, {
			op: 'create',
			input: { subject: 'large', body: 'x'.repeat(200000) },
		})
		// Seed the last fitting snapshot instead of rewriting several GB in 251 saves.
		const db = await first.getConnection()
		try {
			const [row] = await rows(
				db,
				'SELECT snapshot,summary FROM AI_BroadcastDraft WHERE id=?',
				[id],
			)
			const state = JSON.parse(row!.snapshot)
			state.versions = Array(251).fill(state.versions[0])
			state.revision = 251
			const snapshot = JSON.stringify(state)
			expect(Buffer.byteLength(snapshot)).toBeLessThan(48 * 1024 * 1024)
			await db.execute(
				'UPDATE AI_BroadcastDraft SET snapshot=?,summary=?,revision=251 WHERE id=?',
				[
					snapshot,
					JSON.stringify({ ...JSON.parse(row!.summary), version: 251 }),
					id,
				],
			)
			await db.execute(
				'UPDATE AI_BroadcastEvent SET version=251,seq=251 WHERE draft=?',
				[id],
			)
		} finally {
			db.release()
		}
		await expect(
			service.mutate(caller, {
				op: 'edit',
				id,
				version: 251,
				input: { subject: 'next' },
			}),
		).rejects.toMatchObject({ status: 422, code: 'history-full' })
		expect(await service.get(id)).toMatchObject({
			version: 251,
			subject: 'large',
		})
	}, 60000)
})
