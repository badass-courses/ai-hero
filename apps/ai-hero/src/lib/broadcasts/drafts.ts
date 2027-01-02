import { AI_HERO_SKILLS_DROVR_SENDER } from '../drovr-broadcasts'
import { createHash, randomUUID } from 'node:crypto'
import {
	Actor,
	openHost,
	State,
	type Ports,
	type Commit,
} from '@rat-stack/broadcast-drafts'
import { Effect, Schema } from 'effect'
import { z } from 'zod'
import {
	mysqlStorage,
	rows,
	using,
	type Acquire,
	KeyConflict,
	HistoryFull,
} from './mysql'
import type { BroadcastReader, BroadcastStore } from './reader'
import {
	broadcast,
	broadcastSummary,
	broadcastQuery,
	broadcastVersion,
	broadcastText,
	type Broadcast,
	type BroadcastSummary,
	type BroadcastQuery,
	type broadcastCreate,
	type broadcastEdit,
} from './schema'

export class BroadcastError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		readonly currentVersion?: number,
	) {
		super(message)
	}
}
const missing = () =>
	new BroadcastError(404, 'not-found', 'Broadcast or version not found.')
const conflict = () =>
	new BroadcastError(
		409,
		'key-reused',
		'Use a new idempotency key for different content.',
	)
const stale = (version: number) =>
	new BroadcastError(
		409,
		'stale-version',
		'Read the current version before saving.',
		version,
	)
const disabled = () =>
	Effect.die(new Error('Only draft operations are available'))
const ports: Ports = {
	source: () => Effect.succeed(null),
	checks: { prepare: disabled, current: disabled },
	destination: disabled,
	approvers: disabled,
	approval: { ask: disabled, notify: disabled },
	sender: { lookup: disabled, offer: disabled },
}
const decode = Schema.decodeUnknownSync(State)
const iso = (ms: number) => new Date(ms).toISOString()
const digest = (...fields: unknown[]) =>
	createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const cursor = z.strictObject({
	updatedAt: z.iso.datetime(),
	id: z.string().min(1),
})
function before(value?: string) {
	if (!value) return undefined
	try {
		return cursor.parse(JSON.parse(Buffer.from(value, 'base64url').toString()))
	} catch {
		throw new BroadcastError(
			400,
			'invalid-cursor',
			'Use the cursor from the previous page.',
		)
	}
}
function project(
	id: string,
	author: string,
	change: Commit,
	previous: string | null,
	now: number,
): Broadcast {
	const state = decode(change.state)
	const current = state.versions.at(-1)
	if (!current) throw missing()
	const status = (
		{
			Editing: 'editing',
			Preparing: 'checking',
			Ready: 'ready',
			Approved: 'approved',
			HandingOver: 'sending',
			HandedOver: 'sending',
			Discarded: 'discarded',
			Empty: null,
		} as const
	)[state.stage._tag]
	if (!status) throw missing()
	return {
		id,
		kind: 'broadcast',
		origin: 'site',
		status,
		version: state.versions.length,
		...current.text,
		readOnly: status === 'sending' || status === 'discarded',
		scheduledFor: null,
		createdAt: previous
			? broadcastSummary.parse(JSON.parse(previous)).createdAt
			: iso(now),
		updatedAt: iso(now),
		updatedBy: author,
		audience: null,
		sender: AI_HERO_SKILLS_DROVR_SENDER,
		delivery: null,
		links: { admin: `https://www.aihero.dev/admin/broadcasts/${id}` },
		reasons: [],
	}
}
export type Mutation =
	| { op: 'create'; input: z.infer<typeof broadcastCreate> }
	| ({ id: string; version: number } & (
			| { op: 'edit'; input: z.infer<typeof broadcastEdit> }
			| { op: 'discard'; endsApproval: boolean }
			| { op: 'restore' }
	  ))
export type Caller = { author: string; principal: string }

export function createBroadcastService(
	acquire: Acquire,
	archive: BroadcastStore,
) {
	const query = (sql: string, values: (string | number)[]) =>
		using(acquire, (db) => rows(db, sql, values))
	const site: BroadcastStore = {
		async list({ status, limit, before }) {
			const conditions = ['summary IS NOT NULL']
			const args: (string | number)[] = []
			if (status) {
				conditions.push('status=?')
				args.push(status)
			}
			if (before) {
				conditions.push('(updatedAt < ? OR (updatedAt = ? AND id < ?))')
				args.push(
					Date.parse(before.updatedAt),
					Date.parse(before.updatedAt),
					before.id,
				)
			}
			const data = await query(
				`SELECT summary FROM AI_BroadcastDraft WHERE ${conditions.join(' AND ')} ORDER BY updatedAt DESC,id DESC LIMIT ${Number(limit)}`,
				args,
			)
			return data.map((row) => broadcastSummary.parse(JSON.parse(row.summary)))
		},
		async get(id) {
			const [row] = await query(
				'SELECT summary,snapshot FROM AI_BroadcastDraft WHERE id=? AND summary IS NOT NULL',
				[id],
			)
			if (!row) return null
			const state = decode(JSON.parse(row.snapshot))
			return broadcast.parse({
				...JSON.parse(row.summary),
				body: state.versions.at(-1)?.text.body,
				reasons: [],
			})
		},
		async versions(id) {
			const data = await query(
				'SELECT version,subject,author,writtenAt FROM AI_BroadcastEvent WHERE draft=? AND version IS NOT NULL ORDER BY version DESC',
				[id],
			)
			return data.length
				? data.map((row) => ({
						version: row.version,
						subject: row.subject,
						createdAt: iso(row.writtenAt),
						createdBy: row.author,
					}))
				: null
		},
		async version(id, version) {
			const [row] = await query(
				'SELECT d.snapshot,e.author,e.writtenAt FROM AI_BroadcastEvent e JOIN AI_BroadcastDraft d ON d.id=e.draft WHERE e.draft=? AND e.version=?',
				[id, version],
			)
			return row
				? broadcastVersion.parse({
						...decode(JSON.parse(row.snapshot)).versions[version - 1]?.text,
						version,
						createdAt: iso(row.writtenAt),
						createdBy: row.author,
					})
				: null
		},
		async results() {
			return null
		},
	}
	const store = (id: string) => (id.startsWith('site-') ? site : archive)
	const reader: BroadcastReader = {
		get: (id) => store(id).get(id),
		versions: (id) => store(id).versions(id),
		version: (id, n) => store(id).version(id, n),
		results: (id) => store(id).results(id),
		async list(query: BroadcastQuery) {
			const { limit, origin, status } = broadcastQuery.parse(query)
			const window = {
				limit: limit + 1,
				origin,
				status,
				before: before(query.cursor),
			}
			const [fresh, old] = await Promise.all([
				!origin || origin === 'site' ? site.list(window) : [],
				origin === 'site' || (status && status !== 'sent')
					? []
					: archive.list(window),
			])
			const merged = [...fresh, ...old].sort(
				(a, b) =>
					Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
					Buffer.compare(Buffer.from(b.id), Buffer.from(a.id)),
			)
			const broadcasts = merged.slice(0, limit)
			const last = broadcasts.at(-1)
			return {
				broadcasts,
				nextCursor:
					last && merged.length > limit
						? Buffer.from(
								JSON.stringify({ id: last.id, updatedAt: last.updatedAt }),
							).toString('base64url')
						: null,
			}
		},
	}
	async function mutate(
		caller: Caller,
		mutation: Mutation,
		key: string = randomUUID(),
	) {
		const commandId = digest(caller.principal, key)
		const id = mutation.op === 'create' ? `site-${commandId}` : mutation.id
		const intent = digest(mutation)
		const receipt = async () => {
			const [row] = await query(
				'SELECT intent,response FROM AI_BroadcastReceipt WHERE draft=? AND commandId=?',
				[id, commandId],
			)
			if (row && row.intent !== intent) throw conflict()
			return row?.response ? broadcast.parse(JSON.parse(row.response)) : null
		}
		if (mutation.op !== 'create' && store(id) === archive) {
			if (!(await archive.get(id))) throw missing()
			throw new BroadcastError(
				422,
				'read-only',
				'Start a new draft from this broadcast instead.',
			)
		}
		const replay = await receipt()
		if (replay) return replay
		async function command(m: Mutation) {
			if (m.op === 'create') {
				const input = m.input
				if (!('from' in input))
					return {
						_tag: 'CreateDraft',
						text: { preview: '', body: '', label: '', ...input },
					}
				const { id: source, version } = input.from
				const original = version
					? await reader.version(source, version)
					: await reader.get(source)
				if (!original) throw missing()
				const { subject, preview, body, label } = original
				return {
					_tag: 'CreateDraft',
					text: broadcastText.parse({
						subject,
						preview,
						body,
						label: input.label ?? label,
					}),
				}
			}
			const [row] = await query(
				'SELECT summary FROM AI_BroadcastDraft WHERE id=? AND summary IS NOT NULL',
				[id],
			)
			if (!row) throw missing()
			const version = m.version
			if (m.op === 'restore') return { _tag: 'Restore', version }
			if (m.op === 'discard')
				return { _tag: 'Discard', version, endsApproval: m.endsApproval }
			const original = await site.version(id, version)
			if (!original)
				throw stale(broadcastSummary.parse(JSON.parse(row.summary)).version)
			const { subject, preview, body, label } = original
			const { endsApproval = false, ...fields } = m.input
			return {
				_tag: 'EditDraft',
				version,
				endsApproval,
				text: { subject, preview, body, label, ...fields },
			}
		}
		const raw = await command(mutation)
		const storage = mysqlStorage(acquire, {
			intent,
			author: caller.author,
			project: (change, previous, now) =>
				project(id, caller.author, change, previous, now),
		})
		const actor = Actor.cases.Writer.make({ id: caller.principal })
		try {
			const refusal = await Effect.runPromise(
				Effect.scoped(
					Effect.gen(function* () {
						const host = yield* openHost(storage, ports)
						return yield* host.submit(actor, id, raw, commandId).pipe(
							Effect.match({
								onSuccess: () => null,
								onFailure: (error) => error,
							}),
						)
					}),
				),
			)
			if (refusal) {
				if (refusal.reason.startsWith('Stale version'))
					throw stale(refusal.current)
				if (mutation.op === 'restore')
					throw new BroadcastError(
						422,
						'wrong-status',
						'Only a discarded draft can be restored.',
					)
				throw new BroadcastError(422, 'read-only', refusal.reason)
			}
		} catch (error) {
			if (error instanceof KeyConflict) throw conflict()
			if (error instanceof HistoryFull)
				throw new BroadcastError(
					422,
					'history-full',
					'This history is full; start a new draft from this one.',
				)
			throw error
		}
		const answer = await receipt()
		if (!answer) throw new Error('Missing committed broadcast')
		return answer
	}
	return { ...reader, mutate }
}
