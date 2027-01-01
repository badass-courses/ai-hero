// Disposable MySQL only: set AIH_SKILLS_ADMISSION_MYSQL_URL to the
// loopback skills_admission database. No production transport is used.
import http from 'node:http'
import type { AddressInfo } from 'node:net'

import * as databaseSchema from '@/db/schema'
import * as contactSyncSchema from '@/db/contact-sync-schema'
import { preserveQueryResultShape } from '@/db/mysql-query-client'
import { createRequire } from 'node:module'
import { drizzle } from 'drizzle-orm/mysql2'
import mysql, { type Pool } from 'mysql2/promise'
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'

const h = vi.hoisted(() => ({
	db: undefined as unknown,
	sent: [] as any[],
	session: undefined as any,
	env: {} as Record<string, string | undefined>,
	logs: [] as unknown[],
}))
vi.mock('@/db', () => ({
	get db() {
		return h.db
	},
}))
vi.mock('@/db/client', () => ({
	get db() {
		return h.db
	},
}))
vi.mock('@/server/logger', () => {
	const at = (level: string) => async (event: string, fields: unknown) =>
		void h.logs.push({ level, event, fields })
	return {
		log: {
			info: at('info'),
			warn: at('warn'),
			error: at('error'),
			debug: at('debug'),
		},
		serializeError: (e: unknown) => String(e),
	}
})
vi.mock('@/server/redis-client', () => ({ redis: {} }))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: async () => h.session,
}))
vi.mock('@/lib/subscriber-marketing/value-path-gate-d-allowlist', () => ({
	readActiveGateDRuntimeAllowlist: async () => ({
		passed: true,
		allowlist: { authorizationMode: 'rolling-public-enrollment' },
		reviewReasons: [],
	}),
}))
vi.mock('@/lib/subscriber-marketing/value-path-answer-page', async (o) => ({
	...(await o<object>()),
	getValuePathAnswerPages: async () => [],
}))
vi.mock('@/coursebuilder/email-list-provider', () => ({
	emailListProvider: { subscribeToList: vi.fn() },
	subscribeToKitListWithoutFields: vi.fn(),
	KitSubscribeError: class extends Error {},
}))
vi.mock('next/server', () => ({ after: () => undefined }))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (config: unknown, _t: unknown, handler: unknown) => ({
			config,
			handler,
		}),
		send: async (p: any) => {
			for (const e of Array.isArray(p) ? p : [p])
				h.sent.push(structuredClone(e))
			return { ids: ['x'] }
		},
	},
}))

import { env } from '@/env.mjs'
import { skillsNewsletterPathEntry } from '@/inngest/functions/skills-newsletter-path-entry'
import { requestOwnedSkillsEnrolment } from '@/lib/subscriber-marketing/owned-skills-enrolment.server'

// Run both registered handlers with a shared step journal per invocation.
async function runJob(fn: any, event: any) {
	const memo = new Map<string, unknown>()
	const run = async (id: string, work: () => Promise<unknown>) => {
		if (!memo.has(id)) memo.set(id, structuredClone(await work()))
		return memo.get(id)
	}
	const step = {
		run,
		sleep: vi.fn(),
		invoke: (id: string, { function: child, data }: any) =>
			run(id, () => runJob(child, { data })),
		sendEvent: async (id: string, payload: unknown) =>
			run(id, async () => {
				h.sent.push(...[payload].flat())
			}),
	}
	return fn.handler({ event, step, attempt: 0, maxAttempts: 7 })
}
type Stop = {
	reason: 'unsubscribed' | 'bounced' | 'complained'
	scope: string
	createdAt: string
}
const drovr = {
	rows: new Map<string, { email: string }>(),
	actors: new Map<string, 'live' | 'v1' | 'final' | 'refused'>(),
	stops: new Map<string, Stop[]>(),
	lagReads: 0, // reads answered from the old rows after an accepted profile
	pending: [] as { id: string; email: string; reads: number }[],
	calls: [] as string[],
	reset() {
		this.rows.clear()
		this.actors.clear()
		this.stops.clear()
		this.lagReads = 0
		this.pending = []
		this.calls = []
	},
	listState(contactId: string) {
		for (const p of this.pending)
			if (p.reads-- <= 0) this.rows.set(p.id, { email: p.email })
		this.pending = this.pending.filter((p) => !this.rows.has(p.id))
		const row = this.rows.get(contactId)
		const own = this.stops.get(contactId) ?? []
		const twins = row
			? [...this.rows]
					.filter(([id, r]) => id !== contactId && r.email === row.email)
					.flatMap(([id]) =>
						(this.stops.get(id) ?? []).filter((s) => s.scope === 'all'),
					)
			: []
		const stops = [
			...new Map([...own, ...twins].map((s) => [s.scope, s])).values(),
		]
		const base = {
			contactId,
			kitSubscriberId: null,
			scope: 'all',
			tenantId: 'org-aihero',
			forms: [],
			stops,
		}
		if (stops.some((s) => s.scope === 'all'))
			return { ...base, evidence: null, state: 'stopped', unknownReason: null }
		if (row)
			return {
				...base,
				evidence: 'profile',
				state: 'confirmed',
				unknownReason: null,
			}
		// drovr origin/main contactListStateOf + listStateOf: a lookup by contactId
		// of a contact it does not know. 'no-contact' exists only for Kit ids.
		return {
			...base,
			evidence: null,
			state: 'unknown',
			unknownReason: 'no-consent-evidence',
		}
	},
	take(e: any): { status: string; detail?: any } {
		const actor = this.actors.get(e.contactId)
		if (e.type === 'contact.created') {
			if (!actor) this.actors.set(e.contactId, 'live')
			return { status: 'accepted' }
		}
		// drovr events.ts failedBatchItem: event-not-live is `failed`, other actor 4xx `rejected`; detail is a string
		const refuse = (code: string) =>
			code === 'event-not-live'
				? {
						status: 'failed',
						detail: `${code}: synthetic`,
						retryClass: 'unknown',
					}
				: {
						status: 'rejected',
						detail: JSON.stringify({ code, error: 'synthetic' }),
					}
		if (!actor) return refuse('cold-start-unhandled')
		if (actor === 'refused') return refuse('malformed')
		// These actor refusals still project the address before returning.
		if (actor === 'v1' || actor === 'final')
			this.rows.set(e.contactId, { email: e.payload.email })
		if (actor === 'v1') return refuse('event-not-live')
		if (actor === 'final') return refuse('contact-final')
		if (e.type === 'contact.profile.updated' && !this.rows.has(e.contactId))
			this.pending.push({
				id: e.contactId,
				email: e.payload.email,
				reads: this.lagReads,
			})
		return { status: 'accepted' }
	},
}
const server = http.createServer((req, res) => {
	let body = ''
	req
		.on('data', (d) => (body += d))
		.on('end', () => {
			const url = new URL(req.url!, 'http://x')
			const reply = (s: number, b: unknown) => {
				res.writeHead(s, { 'content-type': 'application/json' })
				res.end(JSON.stringify(b))
			}
			if (url.pathname === '/contact-list-state') {
				const a = drovr.listState(url.searchParams.get('contactId')!)
				drovr.calls.push(`read:${a.state}/${a.unknownReason}`)
				return reply(200, a)
			}
			const input = JSON.parse(body || '{}')
			const events = Array.isArray(input) ? input : input.events
			if (!events) return reply(500, {})
			const results = events.map((e: any, index: number) => ({
				index,
				idempotencyKey: e.idempotencyKey,
				...drovr.take(e),
			}))
			drovr.calls.push(
				...events.map(
					(e: any, i: number) =>
						`post:${e.type}:${results[i].status}${results[i].detail ? `(${results[i].detail.slice(0, 40)})` : ''}`,
				),
			)
			reply(200, {
				accepted: results.filter((r: any) => r.status === 'accepted').length,
				rejected: results.filter((r: any) => r.status === 'rejected').length,
				failed: results.filter((r: any) => r.status === 'failed').length,
				results,
			})
		})
})

const mysqlUrl = process.env.AIH_SKILLS_ADMISSION_MYSQL_URL
describe.skipIf(!mysqlUrl)(
	'owned Skills click with a delayed directory',
	() => {
		let pool: Pool
		beforeAll(async () => {
			const url = new URL(mysqlUrl!)
			if (
				url.protocol !== 'mysql:' ||
				!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
				url.pathname !== '/skills_admission' ||
				process.env.NODE_ENV === 'production' ||
				process.env.VERCEL_ENV === 'production'
			)
				throw new Error('Expected a disposable local Skills admission database')
			pool = mysql.createPool({
				uri: mysqlUrl!,
				timezone: 'Z',
				multipleStatements: true,
			})
			const acquire = pool.getConnection.bind(pool)
			pool.getConnection = (async () =>
				preserveQueryResultShape(await acquire())) as any
			const {
				generateMySQLMigration: generateMigration,
				generateMySQLDrizzleJson: generateDrizzleJson,
			} = createRequire(import.meta.url)('drizzle-kit/api')
			const ddl = await generateMigration(
				await generateDrizzleJson({}),
				await generateDrizzleJson({ ...databaseSchema, ...contactSyncSchema }),
			)
			for (const s of ddl)
				if (/^CREATE TABLE/.test(s.trim()))
					await pool.query(s.replace(/ ON UPDATE CURRENT_TIMESTAMP/g, ''))
			h.db = drizzle(pool, { schema: databaseSchema, mode: 'default' })
			await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
			const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
			const real = globalThis.fetch
			vi.stubGlobal('fetch', (input: any, init: any) => {
				if (new URL(input?.url ?? input).origin !== base)
					throw new Error(`outside connection blocked`)
				return real(input, init)
			})
			h.env = {
				NEXT_PUBLIC_URL: 'http://localhost:3000',
				AI_HERO_VALUE_PATH_TOKEN_SECRET: 'synthetic',
				DROVR_SHADOW_INGEST_URL: `${base}/events`,
				DROVR_API_BASE_URL: base,
				DROVR_API_KEY_ORG_AIHERO: 'synthetic',
				AIH_ENROLMENT_OFF_KIT_ENABLED: 'true',
			}
			Object.assign(env, h.env)

			for (const [key, value] of Object.entries({
				DROVR_SHADOW_INGEST_URL: `${base}/events`,
				DROVR_API_KEY_ORG_AIHERO: 'synthetic',
				AIH_DROVR_OWNER_PERCENT: '100',
				AIH_KIT_MIRROR_WRITES_ENABLED: 'false',
			}))
				vi.stubEnv(key, value)
		}, 120_000)
		afterAll(async () => {
			vi.unstubAllGlobals()
			vi.unstubAllEnvs()
			await pool?.end()
			server.close()
		})

		beforeEach(() => {
			drovr.reset()
			h.sent = []
			h.logs = []
			vi.stubEnv('AIH_DROVR_PROFILE_SYNC', 'true')
		})
		let n = 0
		async function play(
			options: {
				lag?: number
				actor?: 'live' | 'v1' | 'final' | 'refused'
				stop?: Stop['reason']
				scope?: string
				replay?: boolean
			} = {},
		) {
			const email = `learner-${++n}@example.test`
			if (options.stop) {
				drovr.rows.set('older', { email })
				drovr.stops.set('older', [
					{
						reason: options.stop,
						scope: options.scope ?? 'all',
						createdAt: '2026-10-01T00:00:00.000Z',
					},
				])
			}
			drovr.lagReads = options.lag ?? 0
			h.session = { session: { user: { id: `user-${n}`, email } } }
			expect(
				await requestOwnedSkillsEnrolment({
					email,
					source: 'skills',
					page: '/skills',
				}),
			).toMatchObject({ success: true })
			const entry = h.sent.find(
				(e) => e.name === 'skills-newsletter/subscribed',
			)
			const event = { ...entry, id: `click-${n}` }
			if (options.actor) drovr.actors.set(entry.data.contactId, options.actor)
			const result = await runJob(skillsNewsletterPathEntry, event)
			if (options.replay) await runJob(skillsNewsletterPathEntry, event)
			const [rows] = await pool.query(
				"SELECT eventType FROM AI_ContactEvent WHERE contactId = ? AND eventType IN ('journey.owner.assigned','value-path.entered')",
				[entry.data.contactId],
			)
			const confirmations = h.sent.filter(
				(e) => e.name === 'drovr/signup.requested',
			)
			expect(JSON.stringify(h.logs)).not.toContain(email)
			return {
				status: result.status,
				requests: new Set(confirmations.map((e) => e.id)).size,
				facts: (rows as { eventType: string }[])
					.map((row) => row.eventType)
					.sort(),
			}
		}

		const entered = {
			status: 'drovr-owned',
			requests: 0,
			facts: ['journey.owner.assigned', 'value-path.entered'],
		}
		const confirmation = { status: 'blocked', requests: 1, facts: [] }
		it.each([0, 1, 2, 3])(
			'admits a clear profile after %i stale reads',
			async (lag) => {
				expect(await play({ lag })).toEqual(entered)
			},
		)
		it.each([0, 1, 2])(
			'requests one confirmation for a returning unsubscribe after %i stale reads, including replay',
			async (lag) => {
				expect(await play({ stop: 'unsubscribed', lag, replay: true })).toEqual(
					confirmation,
				)
			},
		)
		it.each(['bounced', 'complained'] as const)(
			'holds a delayed %s address without requesting confirmation',
			async (stop) => {
				expect(await play({ stop, lag: 2 })).toEqual({
					...confirmation,
					requests: 0,
				})
			},
		)
		it('ignores an unrelated course stop', async () => {
			expect(
				await play({ stop: 'unsubscribed', scope: 'course:other' }),
			).toEqual(entered)
		})
		it('requests one confirmation if a refused push never projects', async () => {
			expect(await play({ actor: 'refused', replay: true })).toEqual(confirmation)
			expect(drovr.calls.at(-1)).toBe('read:unknown/no-consent-evidence')
		})
		it.each(['v1', 'final'] as const)(
			'admits a confirmed address projected despite %s refusal',
			async (actor) => {
				expect(await play({ actor })).toEqual(entered)
				expect(drovr.calls.at(-1)).toBe('read:confirmed/null')
				expect(
					drovr.calls.filter((call) =>
						call.startsWith('post:contact.profile.updated'),
					),
				).toHaveLength(1)
			},
		)
		it.each(['v1', 'final'] as const)(
			'respects a bounce projected despite %s refusal',
			async (actor) => {
				expect(await play({ actor, stop: 'bounced' })).toEqual({
					...confirmation,
					requests: 0,
				})
				expect(drovr.calls.at(-1)).toBe('read:stopped/null')
			},
		)
		it('requests confirmation with profile sync disabled', async () => {
			vi.stubEnv('AIH_DROVR_PROFILE_SYNC', 'false')
			expect(await play()).toEqual(confirmation)
		})
		it('requests confirmation when projection never catches up', async () => {
			expect(await play({ lag: 10 })).toEqual(confirmation)
		})
	},
)
