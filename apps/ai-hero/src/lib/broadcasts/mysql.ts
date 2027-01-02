import type {
	Commit,
	Receipt,
	Snapshot,
	Storage,
} from '@rat-stack/broadcast-drafts'
import { Cause, Context, Effect, Exit } from 'effect'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import type { Broadcast } from './schema'

export type Acquire = () => Promise<PoolConnection>
type Event = Commit['events'][number]
export type WriteContext = {
	intent: string
	author: string
	project: (commit: Commit, previous: string | null, now: number) => Broadcast
}

export async function rows(
	db: PoolConnection,
	sql: string,
	args: (string | number)[] = [],
) {
	const [result] = await db.execute<RowDataPacket[]>(
		{ sql, timeout: 10000 },
		args,
	)
	return result
}
export async function using<A>(
	acquire: Acquire,
	run: (db: PoolConnection) => Promise<A>,
) {
	const db = await acquire()
	try {
		return await run(db)
	} finally {
		db.release()
	}
}
function snapshot(row?: RowDataPacket): Snapshot {
	return {
		state: row?.snapshot ? JSON.parse(row.snapshot) : null,
		version: row?.revision ?? 0,
	}
}
async function clock(db: PoolConnection) {
	const [row] = await rows(
		db,
		'SELECT CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000 AS UNSIGNED) AS ms',
	)
	if (!Number.isSafeInteger(row?.ms))
		throw new Error('Database time unavailable')
	return Number(row!.ms)
}

// Only the deciding fiber and its children borrow the locked connection.
const locked = Context.Reference<PoolConnection | null>('broadcast/locked', {
	defaultValue: () => null,
})

export class HistoryFull extends Error {}

// Leave room for statement framing and escaping below the 64 MiB packet limit.
export function encodeHistory(state: Commit['state']) {
	const snapshot = JSON.stringify(state)
	if (Buffer.byteLength(snapshot, 'utf8') > 48 * 1024 * 1024)
		throw new HistoryFull()
	return snapshot
}

async function persist(
	db: PoolConnection,
	id: string,
	key: string,
	change: Commit,
	previous: RowDataPacket,
	write?: WriteContext,
) {
	const { state, version, events, fingerprint, result } = change
	let response: Broadcast | null = null
	if (events.length) {
		const now = await clock(db)
		response = write?.project(change, previous.summary, now) ?? null
		const summary = response
			? JSON.stringify({ ...response, body: undefined, reasons: undefined })
			: null
		await db.execute(
			'UPDATE AI_BroadcastDraft SET snapshot=?,revision=?,summary=?,status=?,updatedAt=? WHERE id=?',
			[
				encodeHistory(state),
				version,
				summary,
				response?.status ?? null,
				now,
				id,
			],
		)
		for (const event of events) {
			const seq = event.envelope.seq
			const written =
				response &&
				response.version >
					(previous.summary ? JSON.parse(previous.summary).version : 0)
					? response
					: null
			await db.execute(
				'INSERT INTO AI_BroadcastEvent (draft,seq,payload,version,author,writtenAt,subject) VALUES (?,?,?,?,?,?,?)',
				[
					id,
					seq,
					JSON.stringify(event),
					written?.version ?? null,
					write?.author ?? null,
					now,
					written?.subject ?? null,
				],
			)
			await db.execute(
				'INSERT INTO AI_BroadcastNotice (draft,seq) VALUES (?,?)',
				[id, seq],
			)
		}
	}
	await db.execute(
		'INSERT INTO AI_BroadcastReceipt (draft,commandId,payload,intent,response) VALUES (?,?,?,?,?)',
		[
			id,
			key,
			JSON.stringify({ fingerprint, result }),
			write?.intent ?? null,
			response ? JSON.stringify(response) : null,
		],
	)
}

export function mysqlStorage(acquire: Acquire, write?: WriteContext): Storage {
	const query = (sql: string, args: (string | number)[] = []) =>
		Effect.promise(() => using(acquire, (db) => rows(db, sql, args)))
	const transact: Storage['transact'] = (id, key, decide) => {
		const attempt = Effect.acquireUseRelease(
			Effect.promise(acquire),
			(db) =>
				Effect.gen(function* () {
					// Don't return the connection to the pool mid-query on interruption.
					const [current, prior] = yield* Effect.uninterruptible(
						Effect.promise(async () => {
							await db.beginTransaction()
							await db.execute(
								'INSERT INTO AI_BroadcastDraft (id) VALUES (?) ON DUPLICATE KEY UPDATE id=id',
								[id],
							)
							const [current] = await rows(
								db,
								'SELECT snapshot,revision,summary FROM AI_BroadcastDraft WHERE id=? FOR UPDATE',
								[id],
							)
							const [prior] = await rows(
								db,
								'SELECT payload,intent FROM AI_BroadcastReceipt WHERE draft=? AND commandId=?',
								[id, key],
							)
							if (!current) throw new Error('Draft lock missing')
							return [current, prior] as const
						}),
					)
					const receipt: Receipt | undefined = prior
						? JSON.parse(prior.payload)
						: undefined
					// HTTP intent precedes expansion of a partial edit or a copy of the latest version.
					if (write && receipt) {
						if (prior?.intent !== write.intent)
							return yield* Effect.die(new KeyConflict())
						return receipt.result
					}
					const next = yield* decide(snapshot(current), receipt).pipe(
						Effect.provideService(locked, db),
					)
					if (!('result' in next)) return next
					yield* Effect.uninterruptible(
						Effect.promise(() => persist(db, id, key, next, current, write)),
					)
					return next.result
				}),
			(db, exit) =>
				Effect.promise(async () => {
					try {
						if (Exit.isSuccess(exit)) await db.commit()
						else await db.rollback()
					} catch (error) {
						db.destroy()
						throw error
					} finally {
						db.release()
					}
				}),
		)
		const retry = (left: number): ReturnType<Storage['transact']> =>
			attempt.pipe(
				Effect.catchCause((cause) => {
					const error = Cause.squash(cause)
					return left &&
						error instanceof Error &&
						'code' in error &&
						error.code === 'ER_LOCK_DEADLOCK'
						? retry(left - 1)
						: Effect.failCause(cause)
				}),
			)
		return retry(3)
	}
	return {
		now: Effect.flatMap(locked, (db) =>
			Effect.promise(() => (db ? clock(db) : using(acquire, clock))),
		),
		ids: Effect.map(
			query('SELECT id FROM AI_BroadcastDraft WHERE snapshot IS NOT NULL'),
			(data) => data.map((row) => String(row.id)),
		),
		read: (id) =>
			Effect.map(
				query('SELECT snapshot,revision FROM AI_BroadcastDraft WHERE id=?', [
					id,
				]),
				(data) => snapshot(data[0]),
			),
		history: (id) =>
			Effect.map(
				query(
					'SELECT payload FROM AI_BroadcastEvent WHERE draft=? ORDER BY seq',
					[id],
				),
				(data) => data.map((row) => JSON.parse(row.payload) as Event),
			),
		pending: Effect.map(
			query(
				'SELECT e.draft,e.payload FROM AI_BroadcastNotice n JOIN AI_BroadcastEvent e USING (draft,seq) ORDER BY e.draft,e.seq',
			),
			(data) =>
				data.map((row) => ({
					id: String(row.draft),
					event: JSON.parse(row.payload) as Event,
				})),
		),
		acknowledge: (id, seq) =>
			Effect.asVoid(
				query('DELETE FROM AI_BroadcastNotice WHERE draft=? AND seq=?', [
					id,
					seq,
				]),
			),
		transact,
	}
}
export class KeyConflict extends Error {}
