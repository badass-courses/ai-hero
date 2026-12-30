import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { MySqlDatabase } from 'drizzle-orm/mysql-core'
import { drizzle } from 'drizzle-orm/mysql2'
import mysql, { type Pool } from 'mysql2/promise'
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'

import { preserveQueryResultShape } from '@/db/mysql-query-client'
import { validateMySqlIntegrationServerUrl } from '@/lib/team-purchase-mysql-test-guard'

import { contactEmailWriteValues } from './contact-email-equivalence'
import {
	reconcileSkillsConfirmations,
	ReconcilerEvidenceUnavailableError,
	SKILLS_CONFIRMATION_RECONCILIATION_LIMIT,
	SKILLS_CONFIRMATION_RECONCILIATION_START,
	SKILLS_NEWSLETTER_FORM_ID,
	type SkillsConfirmationEvent,
} from './signup-confirmation-reconciler.server'

// The real reconciler query against disposable MySQL: which confirmed Kit
// subscribers count as already entered, and which get replayed.
const TO = '2026-09-26T00:00:00.000Z'
const serverUrl = process.env.AIH_EVERGREEN_JOURNEY_MYSQL_TEST_SERVER_URL
const integration = describe.skipIf(!serverUrl)

type KitRow = {
	id: string
	email: string
	addedAt: string
	fields?: Record<string, string>
}
type KitPage = (url: URL) => Response | undefined

integration('skills confirmation reconciler on disposable MySQL', () => {
	let server: Pool | undefined
	let pool: Pool
	let name: string | undefined
	let database: MySqlDatabase<any, any, any>
	let kitActive: KitRow[]
	let kitTagged: Map<string, string[]>
	let kitSequences: Map<string, string[]>
	let kitOverride: KitPage | undefined

	beforeAll(async () => {
		if (!serverUrl || process.env.CI !== 'true')
			throw new Error('Explicit disposable CI server required')
		const safe = validateMySqlIntegrationServerUrl(serverUrl, {
			nodeEnv: process.env.NODE_ENV,
			vercelEnv: process.env.VERCEL_ENV,
		})
		server = mysql.createPool({ uri: safe.toString(), timezone: 'Z' })
		name = `aih_confirm_reconciler_${randomUUID().replaceAll('-', '')}`
		await server.query(
			`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
		)
		const target = new URL(safe)
		target.pathname = `/${name}`
		pool = preserveQueryResultShape(
			mysql.createPool({
				uri: target.toString(),
				timezone: 'Z',
				multipleStatements: true,
			}),
		)
		for (const migration of [
			'20260504_ai_hero_subscriber_marketing_gate_a.sql',
			'20260714_ai_hero_optin_attribution.sql',
			'20260714_ai_hero_signup_conversion_upload.sql',
			// The canonical email key (prod has it; the plan is its DDL).
			'plans/20260908_contact_email_equivalence.sql',
		])
			await pool.query(
				await fs.readFile(
					new URL(`../../db/migrations/${migration}`, import.meta.url),
					'utf8',
				),
			)
		database = drizzle(pool, { mode: 'planetscale' })
	})

	afterAll(async () => {
		await pool?.end()
		if (server && name) await server.query(`DROP DATABASE \`${name}\``)
		await server?.end()
	})

	beforeEach(async () => {
		for (const table of [
			'AI_SideEffectIntent',
			'AI_ContactEvent',
			'AI_ContactState',
			'AI_GoogleAdsSignupConversionUpload',
			'AI_ProviderIdentity',
			'AI_Contact',
		])
			await pool.query(`DELETE FROM ${table}`)
		kitActive = []
		kitTagged = new Map()
		kitSequences = new Map()
		kitOverride = undefined
		vi.stubEnv('CONVERTKIT_V4_API_KEY', 'test-kit-key')
		vi.stubGlobal('fetch', async (input: URL | string) => {
			const url = new URL(String(input))
			const overridden = kitOverride?.(url)
			if (overridden) return overridden
			// One subscriber's tags (row 211 reads them per candidate).
			const tagsOf = /\/v4\/subscribers\/(\d+)\/tags$/.exec(url.pathname)?.[1]
			if (tagsOf)
				return Response.json({
					tags: [...kitTagged]
						.filter(([, ids]) => ids.includes(tagsOf))
						.map(([id]) => ({ id: Number(id), name: id, tagged_at: TO })),
					pagination: { has_next_page: false, end_cursor: null },
				})
			const tag = /\/v4\/tags\/(\d+)\/subscribers$/.exec(url.pathname)?.[1]
			const sequence = /\/v4\/sequences\/(\d+)\/subscribers$/.exec(
				url.pathname,
			)?.[1]
			const rows = tag
				? kitActive.filter((row) => kitTagged.get(tag)?.includes(row.id))
				: sequence
					? kitActive.filter((row) =>
							kitSequences.get(sequence)?.includes(row.id),
						)
					: url.searchParams.get('status') === 'active'
						? kitActive
						: []
			const subscribers = rows.map((row) => ({
				id: Number(row.id),
				email_address: row.email,
				state: 'active',
				created_at: row.addedAt,
				added_at: row.addedAt,
				fields: row.fields ?? {},
			}))
			return Response.json({
				subscribers,
				pagination: { has_next_page: false, end_cursor: null },
			})
		})
	})

	afterEach(() => {
		vi.unstubAllGlobals()
		vi.unstubAllEnvs()
	})

	let addedMinute = 0
	function confirmed(id: string): KitRow {
		addedMinute += 1
		const row = {
			id,
			email: `learner-${id}@example.test`,
			addedAt: new Date(
				Date.parse(SKILLS_CONFIRMATION_RECONCILIATION_START) +
					addedMinute * 60_000,
			).toISOString(),
		}
		kitActive.push(row)
		return row
	}

	async function captured(row: KitRow, subscribed = true) {
		const contactId = `contact-${row.id}`
		await contactRow(contactId, row.email)
		await pool.query(
			"INSERT INTO AI_ProviderIdentity (id, contactId, provider, externalId, evidence) VALUES (?, ?, 'kit', ?, '{}')",
			[`identity-${row.id}`, contactId, row.id],
		)
		if (subscribed)
			await event(
				row,
				'skills-newsletter.subscribed',
				`skills-form:${SKILLS_NEWSLETTER_FORM_ID}:subscriber:${row.id}`,
			)
		return contactId
	}

	async function contactRow(id: string, email: string) {
		const values = contactEmailWriteValues(email)
		await pool.query(
			'INSERT INTO AI_Contact (id, email, emailKey, emailKeySource) VALUES (?, ?, ?, ?)',
			[id, values.email, values.emailKey, values.emailKeySource],
		)
	}

	async function intent(contactId: string, type: string) {
		await pool.query(
			"INSERT INTO AI_SideEffectIntent (id, nextActionId, contactId, provider, type, status, idempotencyKey, gates, reviewReasons, metadata) VALUES (?, ?, ?, 'kit', ?, 'planned', ?, '{}', '[]', '{}')",
			[randomUUID(), randomUUID(), contactId, type, randomUUID()],
		)
	}

	/** A contact Kit knows under another subscriber id, stored as typed. */
	async function addressOnlyContact(id: string, storedEmail: string) {
		await contactRow(id, storedEmail)
		await pool.query(
			"INSERT INTO AI_ProviderIdentity (id, contactId, provider, externalId, evidence) VALUES (?, ?, 'kit', ?, '{}')",
			[`identity-${id}`, id, `other-kit-${id}`],
		)
	}

	async function event(
		row: KitRow,
		eventType: string,
		providerEventId: string,
		providerReference = `kit:${providerEventId}`,
	) {
		await pool.query(
			"INSERT INTO AI_ContactEvent (id, contactId, providerIdentityId, provider, providerEventId, providerReference, eventType, semanticIdempotencyKey, privacyLevel, identityEvidence, payloadSummary, schemaVersion, occurredAt) VALUES (?, ?, ?, 'kit', ?, ?, ?, ?, 'internal', '{}', '{}', 1, ?)",
			[
				randomUUID(),
				`contact-${row.id}`,
				`identity-${row.id}`,
				providerEventId,
				providerReference,
				eventType,
				`kit:${eventType}:${row.id}:${providerEventId}`,
				new Date(row.addedAt),
			],
		)
	}

	async function drovrOwned(
		row: KitRow,
		journeyId = 'value-path-skills-course',
	) {
		const contactId = await captured(row)
		await event(
			row,
			'journey.owner.assigned',
			`drovr-owner:${contactId}:${journeyId}`,
		)
	}

	async function legacyEntered(row: KitRow) {
		await captured(row)
		await event(
			row,
			'value-path.entered',
			`value-path-entry:${row.id}`,
			'value-path:ai-hero-skills-workflow',
		)
	}

	it('records only matching drovr DOI confirmations once and counts the union in both metrics', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const { getAdsCourseFunnelMetrics } =
			await import('@/lib/ads-course-metrics')
		const { getLocalSignupConversionStatus } =
			await import('@/lib/signup-conversion-status')
		const { mapDrovrShadowFact } = await import('./drovr-shadow-emitter')
		const { DrizzleCaptureMarketingRepository } =
			await import('./drizzle-capture-repository')
		vi.stubEnv('AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED', 'false')
		const to = '2026-11-28T14:00:00.000Z'
		for (const id of ['1', '2', '3', '4']) {
			const row = {
				id,
				email: `learner-${id}@example.test`,
				addedAt: '2026-11-28T08:00:00Z',
			}
			await captured(row, id === '1' || id === '4')
			if (id !== '4')
				await event(row, 'skills-newsletter.doi-requested', `doi-${id}`)
		}
		await pool.query(
			"UPDATE AI_Contact SET createdAt = '2026-11-28 08:00:00' WHERE id IN ('contact-1','contact-2','contact-3','contact-4')",
		)
		await pool.query(
			"UPDATE AI_Contact SET optInAttribution = JSON_OBJECT('gclid', 'fixture-click') WHERE id IN ('contact-1','contact-2')",
		)
		const reads = vi.fn(async (contactId: string) => ({
			contactId: contactId === 'contact-3' ? 'mismatched' : contactId,
			kitSubscriberId: null,
			tenantId: 'org-aihero' as const,
			scope: 'all' as const,
			state: 'confirmed' as const,
			forms: [
				{
					formId: 'skills-newsletter',
					state: 'confirmed' as const,
					...(contactId === 'contact-2'
						? { confirmedAt: '2026-11-28T09:00:00.000Z' }
						: {}),
				},
			],
			stops: [],
			unknownReason: null,
		}))
		const observedAt = '2026-11-28T13:55:00.000Z'
		const input = {
			database,
			to,
			tier: 'recent' as const,
			read: reads,
			now: () => Date.parse(observedAt),
		}
		const firstPoll = await observeDrovrSignupConfirmations(input)
		expect(firstPoll.counts).toMatchObject({
			confirmed: 2,
			confirmedProviderDated: 1,
			confirmedProxyDated: 1,
		})
		const replay = await observeDrovrSignupConfirmations(input)
		expect(replay.counts).toMatchObject({
			confirmed: 0,
			confirmedProviderDated: 0,
			confirmedProxyDated: 0,
		})
		expect(reads.mock.calls.map(([id]) => id).sort()).toEqual([
			'contact-1',
			'contact-2',
			'contact-3',
			'contact-3',
		])
		const repository = new DrizzleCaptureMarketingRepository(database)
		const confirmed = await repository.findContactEventBySemanticKey(
			'ai-hero:skills-newsletter.confirmed:contact-1',
		)
		expect(confirmed).toMatchObject({
			eventType: 'skills-newsletter.confirmed',
			occurredAt: '2026-11-28T08:00:00.000Z',
			payloadSummary: { confirmedAtSource: 'doi-request-proxy' },
		})
		expect(
			confirmed &&
				mapDrovrShadowFact({ kind: 'contact-event', event: confirmed }),
		).toEqual([])
		const [rows] = await pool.query(
			"SELECT COUNT(*) AS count FROM AI_ContactEvent WHERE eventType = 'skills-newsletter.confirmed'",
		)
		expect(rows).toEqual([{ count: 2 }])
		await expect(
			repository.findContactEventBySemanticKey(
				'ai-hero:skills-newsletter.confirmed:contact-2',
			),
		).resolves.toMatchObject({
			occurredAt: '2026-11-28T09:00:00.000Z',
			payloadSummary: { confirmedAtSource: 'provider' },
		})
		const retryAt = Date.parse(to) + 600_000
		const refused = vi.fn(async () => ({
			unavailable: 'rate-limited' as const,
			httpStatus: 429,
			retryAt,
		}))
		await expect(
			observeDrovrSignupConfirmations({ ...input, read: refused }),
		).resolves.toMatchObject({
			refusal: { retryAt },
			counts: { read: 1, confirmed: 0 },
		})
		expect(refused).toHaveBeenCalledTimes(1)
		const funnel = await getAdsCourseFunnelMetrics(
			{ now: new Date(to) },
			database,
		)
		expect(funnel.stages.signups.range).toBe(2)
		expect(funnel.stages.events.range).toBe(2)
		expect(funnel.stages.uniqueSignups.range).toBe(3)
		expect(funnel.stages.uniqueLearners).toEqual({ range: 2, total: 2 })
		expect(funnel.stages.contacts).toEqual({ range: 2, total: 2 })
		expect(funnel.dropOff).toMatchObject({
			eventToUniqueLearner: { range: 0, total: 0 },
			uniqueLearnerToContact: { range: 0, total: 0 },
			eventToContact: { range: 0, total: 0 },
		})
		expect(funnel.attribution.range).toEqual({
			captured: 1,
			total: 2,
			rate: 0.5,
		})
		expect(funnel.attribution.total).toEqual(funnel.attribution.range)
		expect(funnel.scoreboard.uniqueSignups).toEqual(funnel.stages.uniqueSignups)
		expect(funnel.stages.conversionEvents.range).toBe(4)
		const status = await getLocalSignupConversionStatus(
			{ startAt: new Date('2026-11-28T00:00:00Z'), endAt: new Date(to) },
			database,
		)
		expect(status.allSourceSignups).toMatchObject({
			events: 2,
			uniqueLearners: 2,
			conversionEvents: 4,
			uniqueSignups: 3,
		})
		expect(status.confirmationCoverage.asOf).toBe(new Date(to).toISOString())
	})

	const metricsTo = '2026-11-28T14:00:00Z'

	const withRedis = describe.skipIf(
		!process.env.AIH_DISPOSABLE_REDIS_TEST_SOCKET,
	)
	withRedis('confirmation polling', () => {
		async function pollFixture(
			options: {
				late?: boolean
				providerDate?: string
				original?: string
			} = {},
		) {
			const socket = process.env.AIH_DISPOSABLE_REDIS_TEST_SOCKET!
			const {
				DROVR_CONFIRMATION_COVERAGE_KEY,
				DROVR_CONFIRMATION_HOLD_KEY,
				DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY,
				DROVR_CONFIRMATION_RECENT_CURSOR,
				DROVR_CONFIRMATION_BACKFILL_CURSOR,
				DROVR_CONFIRMATION_STREAK_KEY,
				DROVR_CONFIRMATION_UNAVAILABLE_STREAK_KEY,
				DROVR_CONFIRMATION_RECHECK_KEY,
				DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY,
				confirmationQuarterKey,
				QUARTER_MS,
			} = await import('./drovr-confirmation-poll-state')
			const contactId = await doi(
				'cron-redis-retry',
				options.original ??
					(options.late ? '2026-11-06T14:00:00Z' : '2026-11-28T13:30:00Z'),
			)
			let now = Date.parse(metricsTo)
			const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
			const cli = (args: string[], input?: string) =>
				execFileSync(
					'redis-cli',
					['-s', socket, '-n', '4', '--json', ...args],
					{
						encoding: 'utf8',
						input,
						timeout: 600,
					},
				)
			const { repeatSignupKey } =
				await import('./signup-confirmation-rechecks.server')
			const keys = [
				repeatSignupKey(contactId),
				DROVR_CONFIRMATION_COVERAGE_KEY,
				DROVR_CONFIRMATION_HOLD_KEY,
				DROVR_CONFIRMATION_BACKFILL_COVERAGE_KEY,
				DROVR_CONFIRMATION_RECENT_CURSOR,
				DROVR_CONFIRMATION_BACKFILL_CURSOR,
				DROVR_CONFIRMATION_STREAK_KEY,
				DROVR_CONFIRMATION_UNAVAILABLE_STREAK_KEY,
				DROVR_CONFIRMATION_RECHECK_KEY,
				DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY,
				confirmationQuarterKey(now),
				confirmationQuarterKey(now + 2 * QUARTER_MS),
			]
			cli(['DEL', ...keys])
			const encode = (part: unknown): unknown =>
				Array.isArray(part)
					? part.map(encode)
					: typeof part === 'string'
						? Buffer.from(part).toString('base64')
						: part
			let failCheckpoint = !options.late
			let providerReads = 0
			vi.stubEnv('AIH_DROVR_CONFIRMATION_METRICS_ENABLED', 'true')
			vi.stubEnv('DROVR_API_BASE_URL', 'https://provider.fixture.test')
			vi.stubEnv('DROVR_API_KEY_ORG_AIHERO', 'synthetic')
			vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.fixture.test')
			vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'synthetic')
			vi.stubGlobal(
				'fetch',
				async (input: URL | string, init?: RequestInit) => {
					const url = new URL(String(input))
					if (url.hostname === 'provider.fixture.test') {
						providerReads++
						expect(url.searchParams.get('contactId')).toBe(contactId)
						const state = confirmedListState(contactId)
						if (options.late) {
							const pending = now < Date.parse(metricsTo) + 3 * 86_400_000
							state.state = pending ? 'unconfirmed' : 'confirmed'
							state.forms = [
								{
									formId: 'skills-newsletter',
									state: state.state,
									confirmedAt: pending ? undefined : options.providerDate,
								},
							]
						}
						return Response.json(state)
					}
					expect(url.hostname).toBe('redis.fixture.test')
					const commands = JSON.parse(String(init?.body)) as
						| string[]
						| string[][]
					const wrap = (result: unknown) => ({ result: encode(result) })
					if (url.pathname === '/multi-exec') {
						const batch = commands as string[][]
						if (
							failCheckpoint &&
							batch.some(([, key]) => key === DROVR_CONFIRMATION_COVERAGE_KEY)
						) {
							failCheckpoint = false
							return Response.json(
								{ error: 'fixture checkpoint outage' },
								{ status: 503 },
							)
						}
						const lines = [
							'MULTI',
							...batch.map((command) =>
								command.map((arg) => JSON.stringify(String(arg))).join(' '),
							),
							'EXEC',
						].join('\n')
						const replies = cli([], `${lines}\n`).trim().split('\n')
						return Response.json(JSON.parse(replies.at(-1)!).map(wrap))
					}
					const run = (command: string[]) =>
						wrap(JSON.parse(cli(command.map(String))))
					return Response.json(
						url.pathname === '/pipeline'
							? (commands as string[][]).map(run)
							: run(commands as string[]),
					)
				},
			)
			vi.doMock('@/inngest/inngest.server', () => ({
				inngest: { createFunction: vi.fn() },
			}))
			const { runDrovrSignupConfirmationMetrics } =
				await import('@/inngest/functions/drovr-signup-confirmation-metrics')
			const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
			return {
				contactId,
				queued: () => Number(cli(['ZCARD', DROVR_CONFIRMATION_RECHECK_KEY])),
				QUARTER_MS,
				cli,
				DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY,
				DROVR_CONFIRMATION_COVERAGE_KEY,
				DROVR_CONFIRMATION_HOLD_KEY,
				reads: () => providerReads,
				advance: (ms: number) => {
					now += ms
					keys.push(confirmationQuarterKey(now))
				},
				poll: () => runDrovrSignupConfirmationMetrics(logger, database),
				close: () => {
					clock.mockRestore()
					vi.doUnmock('@/inngest/inngest.server')
					cli(['DEL', ...keys])
				},
			}
		}

		it.each(['503', 'timeout', 'invalid-body', 'day-long outage'] as const)(
			'moves failed rechecks behind healthy readers: %s',
			async (failure) => {
				const fixture = await pollFixture({ late: true })
				const { queueConfirmationRechecks } =
					await import('./signup-confirmation-rechecks.server')
				const list = await import('./drovr-list-state')
				const day = 86_400_000
				const start = Date.now()
				const unavailable = failure === '503' ? 1 : 3
				const bad = [fixture.contactId]
				const read = vi
					.spyOn(list, 'readDrovrListStateOutcome')
					.mockImplementation(async (identity) => {
						if (!('contactId' in identity)) throw new Error('expected contact')
						if (
							failure === 'day-long outage'
								? Date.now() < start + day
								: bad.includes(identity.contactId)
						) {
							if (failure === 'timeout' || failure === 'invalid-body')
								return { unavailable: failure }
							return { unavailable: '5xx', httpStatus: 503 }
						}
						return confirmedListState(identity.contactId)
					})
				try {
					for (let i = 1; i < unavailable; i++)
						bad.push(await doi('failed-' + i, '2026-11-06T14:00:00Z'))
					const normal = [
						await doi('normal-a', '2026-11-28T12:00:00Z'),
						await doi('normal-b', '2026-11-28T13:00:00Z'),
					]
					await queueConfirmationRechecks(bad, new Date(start), database)
					await fixture.poll()
					const { DROVR_CONFIRMATION_RECHECK_KEY } =
						await import('./drovr-confirmation-poll-state')
					const due = () =>
						JSON.parse(
							fixture.cli([
								'ZRANGEBYSCORE',
								DROVR_CONFIRMATION_RECHECK_KEY,
								'0',
								String(start + day - 1),
							]),
						)
					if (failure !== 'day-long outage') expect(due()).toEqual([])
					fixture.advance(2 * fixture.QUARTER_MS)
					await fixture.poll()
					if (failure === 'day-long outage') {
						fixture.advance(day)
						await fixture.poll()
						fixture.advance(day)
						await fixture.poll()
					}
					const [facts] = await pool.query(
						"SELECT contactId FROM AI_ContactEvent WHERE eventType='skills-newsletter.confirmed' ORDER BY contactId",
					)
					const expected =
						failure === 'day-long outage' ? [...bad, ...normal] : normal
					expect(facts).toEqual(
						expected.sort().map((contactId) => ({ contactId })),
					)
				} finally {
					read.mockRestore()
					fixture.close()
				}
			},
		)

		it('cron, native MySQL and native Redis recover a timed-out checkpoint without duplicate facts', async () => {
			const {
				poll,
				close,
				reads,
				advance,
				QUARTER_MS,
				cli,
				DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY,
				DROVR_CONFIRMATION_COVERAGE_KEY,
				DROVR_CONFIRMATION_HOLD_KEY,
			} = await pollFixture()
			try {
				const countFacts = async () => {
					const [rows] = await pool.query(
						"SELECT COUNT(*) AS count FROM AI_ContactEvent WHERE eventType = 'skills-newsletter.confirmed'",
					)
					return rows
				}
				await expect(poll()).resolves.toMatchObject({
					status: 'redis-backoff',
				})
				expect(reads()).toBe(1)
				expect(await countFacts()).toEqual([{ count: 1 }])
				expect(
					JSON.parse(cli(['GET', DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY])),
				).toBe('[false]')
				expect(
					Number(cli(['PTTL', DROVR_CONFIRMATION_REFUSAL_SAMPLE_KEY])),
				).toBeGreaterThan(0)
				expect(
					JSON.parse(cli(['GET', DROVR_CONFIRMATION_COVERAGE_KEY])),
				).toBeNull()
				expect(
					JSON.parse(cli(['GET', DROVR_CONFIRMATION_HOLD_KEY])),
				).not.toBeNull()
				advance(QUARTER_MS)
				await expect(poll()).resolves.toMatchObject({ status: 'backoff' })
				advance(QUARTER_MS)
				await expect(poll()).resolves.toMatchObject({
					counts: { confirmed: 0, read: 0 },
				})
				expect(reads()).toBe(1)
				expect(await countFacts()).toEqual([{ count: 1 }])
				expect(
					JSON.parse(cli(['GET', DROVR_CONFIRMATION_COVERAGE_KEY])),
				).not.toBeNull()
				expect(JSON.parse(cli(['GET', DROVR_CONFIRMATION_HOLD_KEY]))).toBeNull()
			} finally {
				close()
			}
		})

		it.each([
			['2026-11-06T14:00:00Z', '2026-12-01T13:15:00.000Z'],
			['2026-11-06T14:00:00Z', undefined],
			['2026-11-08T14:00:00Z', undefined],
		] as const)(
			'rechecks a repeat of %s past the original window, once (provider date %s)',
			async (original, providerDate) => {
				const fixture = await pollFixture({
					late: true,
					providerDate,
					original,
				})
				try {
					const { queueConfirmationRechecks } =
						await import('./signup-confirmation-rechecks.server')
					await queueConfirmationRechecks(
						[fixture.contactId],
						new Date(metricsTo),
						database,
					)
					// A delayed callback from a previous submission cannot replace it.
					await queueConfirmationRechecks(
						[fixture.contactId],
						new Date(Date.parse(metricsTo) - 60_000),
						database,
					)
					expect(fixture.queued()).toBe(1)
					for (let day = 0; day < 3; day++) {
						await expect(fixture.poll()).resolves.toMatchObject({
							counts: { confirmed: 0 },
						})
						expect(fixture.queued()).toBe(1)
						fixture.advance(86_400_000)
					}
					await expect(fixture.poll()).resolves.toMatchObject({
						counts: { confirmed: 1 },
					})
					fixture.advance(86_400_000)
					await expect(fixture.poll()).resolves.toMatchObject({
						counts: { read: 0 },
					})
					await queueConfirmationRechecks(
						[fixture.contactId],
						new Date(Date.now()),
						database,
					)
					expect(fixture.queued()).toBe(0)
					const [facts] = await pool.query(
						"SELECT occurredAt FROM AI_ContactEvent WHERE eventType='skills-newsletter.confirmed'",
					)
					expect(facts).toEqual([
						{ occurredAt: new Date(providerDate ?? metricsTo) },
					])
				} finally {
					fixture.close()
				}
			},
		)
	})

	async function doi(id: string, addedAt: string) {
		const row = { id, email: `doi-${id}@example.test`, addedAt }
		await captured(row, false)
		await event(
			row,
			'skills-newsletter.doi-requested',
			`doi-request:skills-newsletter:${id}`,
		)
		return `contact-${id}`
	}

	function confirmedListState(
		contactId: string,
	): import('./drovr-list-state').DrovrListState {
		return {
			contactId,
			kitSubscriberId: null,
			tenantId: 'org-aihero',
			scope: 'all',
			state: 'confirmed',
			forms: [{ formId: 'skills-newsletter', state: 'confirmed' }],
			stops: [],
			unknownReason: null,
		}
	}

	it('reads expired requests once in the terminal sweep and keeps a live request out of that sweep', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const { confirmationTerminalBefore } =
			await import('./drovr-confirmation-poll-state')
		const terminalBefore = confirmationTerminalBefore(Date.parse(metricsTo))
		const expired = await doi('terminal-pending', '2026-11-07T13:59:58Z')
		const historicallyConfirmed = await doi(
			'terminal-confirmed',
			'2026-11-06T13:00:00Z',
		)
		const active = await doi('active-pending', '2026-11-07T14:00:00Z')
		const read = vi.fn(
			async (id: string): Promise<ReturnType<typeof confirmedListState>> =>
				id === historicallyConfirmed
					? confirmedListState(id)
					: {
							...confirmedListState(id),
							state: 'unconfirmed',
							forms: [{ formId: 'skills-newsletter', state: 'unconfirmed' }],
						},
		)
		const common = { database, to: metricsTo, terminalBefore, read }
		const first = await observeDrovrSignupConfirmations({
			...common,
			tier: 'daily',
			backfillBefore: terminalBefore,
		})
		expect(first.cursor).toBeNull()
		expect(first.counts).toMatchObject({
			read: 2,
			settledUnconfirmed: 1,
			confirmed: 1,
		})
		expect(read.mock.calls.flat()).toEqual([expired, historicallyConfirmed])
		read.mockClear()
		const second = await observeDrovrSignupConfirmations({
			...common,
			tier: 'daily',
			backfillAfter: terminalBefore,
			backfillBefore: new Date(
				Date.parse(terminalBefore) + 1_000,
			).toISOString(),
		})
		expect(second.counts.read).toBe(0)
		const recent = await observeDrovrSignupConfirmations({
			...common,
			tier: 'recent',
		})
		expect(recent.counts).toMatchObject({ read: 1, settledUnconfirmed: 0 })
		expect(read.mock.calls.flat()).toEqual([active])
	})

	it('puts an older confirm on the request day without adding any Ads upload candidate or ledger row', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const { fetchGoogleAdsSignupConversionCandidates } =
			await import('@/lib/google-ads-signup-conversion-upload')
		const { getAdsCourseFunnelMetrics } =
			await import('@/lib/ads-course-metrics')
		const old = await doi('old', '2026-10-28T13:00:00Z')
		const recent = await doi('recent', '2026-10-29T00:00:00Z')
		// Positive control qualifies; the confirmation contact has a click but no subscribedAt.
		await pool.query(
			`
			INSERT INTO AI_ContactState (id,contactId,lifecycle,primaryBucket,allBuckets,whySignals,whoSignals,confidence,rationale,reviewSignals,lastEventId,schemaVersion,optInAttribution)
			VALUES ('state-control', ?, 'new', 'other-unclear', '[]','[]','[]',0,'[]','[]','intake-control',1,?),
			('state-negative', ?, 'new', 'other-unclear', '[]','[]','[]',0,'[]','[]','intake-negative',1,?)
		`,
			[
				recent,
				JSON.stringify({
					gclid: 'example-click',
					subscribedAt: '2026-10-29T00:00:00Z',
				}),
				old,
				JSON.stringify({ gclid: 'negative-click' }),
			],
		)
		const candidates = () =>
			fetchGoogleAdsSignupConversionCandidates({ database })
		const before = await candidates()
		expect(before.map((row) => row.contactId)).toEqual([recent])
		const read = vi.fn(async (id: string) => confirmedListState(id))
		await observeDrovrSignupConfirmations({
			database,
			to: metricsTo,
			tier: 'daily',
			read,
		})
		expect(read.mock.calls).toEqual([[old]])
		const [rows] = await pool.query(
			"SELECT DATE_FORMAT(occurredAt,'%Y-%m-%d') AS day FROM AI_ContactEvent WHERE eventType = 'skills-newsletter.confirmed'",
		)
		expect(rows).toEqual([{ day: '2026-10-28' }])
		const today = await getAdsCourseFunnelMetrics(
			{ now: new Date(metricsTo) },
			database,
		)
		expect(today.stages.uniqueSignups.range).toBe(0)
		expect(await candidates()).toEqual(before)
		const [ledger] = await pool.query(
			'SELECT COUNT(*) AS count FROM AI_GoogleAdsSignupConversionUpload',
		)
		expect(ledger).toEqual([{ count: 0 }])
	})

	it('advances a bounded keyset page through refused or invalid subjects and wraps without skipping the tail', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const requestedAt = '2026-11-27T00:00:00Z'
		for (let i = 0; i < 53; i++)
			await doi(String(i).padStart(2, '0'), requestedAt)
		const read = vi.fn(async (id: string) => {
			const state = confirmedListState(id)
			if (id === 'contact-00')
				return { ...state, state: 'unconfirmed' as const, forms: [] }
			if (id === 'contact-01')
				return {
					...state,
					forms: [{ formId: 'other', state: 'confirmed' as const }],
				}
			return state
		})
		const input = { database, to: metricsTo, tier: 'recent' as const, read }
		const first = await observeDrovrSignupConfirmations(input)
		expect(first.counts.read).toBe(50)
		expect(first.cursor).not.toBeNull()
		const second = await observeDrovrSignupConfirmations({
			...input,
			cursor: first.cursor,
		})
		expect(second.counts.read).toBe(3)
		expect(second.cursor).toBeNull()
		expect(new Set(read.mock.calls.map(([id]) => id)).size).toBe(53)
		read.mockClear()
		const third = await observeDrovrSignupConfirmations({
			...input,
			cursor: second.cursor,
		})
		expect(third.counts.read).toBe(2)
		expect(read.mock.calls.map(([id]) => id).sort()).toEqual([
			'contact-00',
			'contact-01',
		])
		const [rows] = await pool.query(
			"SELECT COUNT(*) AS count FROM AI_ContactEvent WHERE eventType = 'skills-newsletter.confirmed'",
		)
		expect(rows).toEqual([{ count: 51 }])
	})

	it('spends the next poll on fresh arrivals before resuming the sweep, skipping repeated and recorded requests', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const older = await doi('oldest', '2026-11-23T01:00:00Z')
		const prior = await doi('prior', '2026-11-23T02:00:00Z')
		const later = await doi('later', '2026-11-28T13:49:00Z')
		const recorded = await doi('recorded', '2026-11-28T13:45:00Z')
		await event(
			{
				id: 'later',
				email: 'doi-later@example.test',
				addedAt: '2026-11-23T01:30:00Z',
			},
			'skills-newsletter.doi-requested',
			'doi-request:skills-newsletter:later-duplicate',
		)
		const input = { database, to: metricsTo, tier: 'recent' as const }
		await observeDrovrSignupConfirmations({
			...input,
			read: async (id) =>
				id === recorded
					? confirmedListState(id)
					: { ...confirmedListState(id), state: 'unconfirmed', forms: [] },
		})
		const read = vi.fn(async (id: string) => ({
			...confirmedListState(id),
			state: 'unconfirmed' as const,
			forms: [],
		}))
		await observeDrovrSignupConfirmations({
			...input,
			cursor: {
				sweep: { after: { id: prior, requestedAt: '2026-11-23T01:59:59Z' } },
			},
			read,
		})
		expect(read.mock.calls.flat()).toEqual([later, older])
	})

	it.each([
		[400, 'other-4xx'],
		[404, 'not-found'],
		[422, 'other-4xx'],
	] as const)(
		'advances past a permanent HTTP %s even with Retry-After and reads the next row next poll',
		async (httpStatus, unavailable) => {
			const { observeDrovrSignupConfirmations } =
				await import('./drovr-signup-confirmation-metrics.server')
			const poison = await doi('poison', '2026-11-27T02:00:00Z')
			const valid = await doi('valid', '2026-11-27T01:00:00Z')
			const read = vi.fn(async (id: string) =>
				id === poison
					? { unavailable, httpStatus, retryAt: Date.parse(metricsTo) + 60_000 }
					: confirmedListState(id),
			)
			const input = {
				database,
				to: metricsTo,
				tier: 'recent' as const,
				maxReads: 1,
				read,
			}
			const first = await observeDrovrSignupConfirmations(input)
			expect(first).toMatchObject({
				refusal: null,
				counts: { unavailable: 1 },
				unavailableByReason: { [unavailable]: 1 },
			})
			expect(first.cursor?.sweep.blocked).toBeUndefined()
			const second = await observeDrovrSignupConfirmations({
				...input,
				cursor: first.cursor,
			})
			expect(second.counts.confirmed).toBe(1)
			expect(read.mock.calls.flat()).toEqual([poison, valid])
		},
	)

	it('keeps a repeat due when an earlier recheck already read its contact', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const id = await doi('same', '2026-11-27T01:00:00Z')
		const position = { id, requestedAt: metricsTo }
		const complete = vi.fn()
		const result = await observeDrovrSignupConfirmations({
			database,
			to: metricsTo,
			tier: 'recent',
			rechecks: [
				{ position, repeat: true, complete: vi.fn(), defer: vi.fn() },
				{ position, repeat: true, complete, defer: vi.fn() },
			],
			read: async (contactId) => ({
				...confirmedListState(contactId),
				forms: [],
			}),
		})
		expect(result.counts.read).toBe(1)
		expect(complete).not.toHaveBeenCalled()
	})

	it.each([
		['timeout,ok,timeout,timeout,ok', 5, false],
		['503,ok,ok,ok', 4, false],
		['ok,503,timeout,503,ok', 4, true],
		['503,503,503,503,503', 3, true],
		['503,timeout,ok,503,ok', 5, false],
		['503-retry,ok', 1, true],
		['401,ok', 1, true],
		['403,ok', 1, true],
		['429,ok', 1, true],
		['ok,timeout,timeout,timeout,ok', 4, true],
		['timeout,transport,invalid-body,ok', 3, true],
		['ok,ok,timeout,ok', 4, false],
	] as const)(
		'applies the poll threshold to %s',
		async (pattern, reads, paused) => {
			const { observeDrovrSignupConfirmations } =
				await import('./drovr-signup-confirmation-metrics.server')
			const answers = pattern.split(',')
			for (let i = 0; i < answers.length; i++)
				await doi('reader-' + i, '2026-11-27T01:00:00Z')
			const result = await observeDrovrSignupConfirmations({
				database,
				to: metricsTo,
				tier: 'recent',
				read: async (id) => {
					const answer = answers.shift()
					if (answer === '503' || answer === '503-retry')
						return {
							unavailable: '5xx' as const,
							httpStatus: 503,
							...(answer === '503-retry'
								? { retryAt: Date.parse(metricsTo) + 60_000 }
								: {}),
						}
					if (answer === '401' || answer === '403' || answer === '429')
						return {
							unavailable: 'other-4xx' as const,
							httpStatus: Number(answer),
						}
					if (
						answer === 'timeout' ||
						answer === 'transport' ||
						answer === 'invalid-body'
					)
						return { unavailable: answer }
					return confirmedListState(id)
				},
			})
			expect(result.counts.read).toBe(reads)
			expect(result.counts.confirmed).toBe(
				pattern
					.split(',')
					.slice(0, reads)
					.filter((answer) => answer === 'ok').length,
			)
			expect(Boolean(result.refusal)).toBe(paused)
			if (pattern.startsWith('503-retry'))
				expect(result.refusal?.retryAt).toBe(Date.parse(metricsTo) + 60_000)
		},
	)

	it('keeps the exact cursor blocked through transport, timeout and invalid-body outages', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const next = await doi('next', '2026-11-27T01:00:00Z')
		const middle = await doi('middle', '2026-11-27T01:30:00Z')
		const pending = await doi('pending', '2026-11-27T02:00:00Z')
		const input = { database, to: metricsTo, tier: 'recent' as const }
		let cursor: Awaited<
			ReturnType<typeof observeDrovrSignupConfirmations>
		>['cursor'] = null
		for (const unavailable of [
			'transport',
			'timeout',
			'invalid-body',
		] as const) {
			const read = vi.fn(async () => ({ unavailable }))
			const result = await observeDrovrSignupConfirmations({
				...input,
				cursor,
				read,
			})
			expect(result).toMatchObject({
				refusal: {},
				unavailableByReason: { [unavailable]: 3 },
			})
			expect(result.cursor?.sweep).toMatchObject({
				after: null,
				blocked: { requestedAt: '2026-11-27T02:00:00.000Z' },
			})
			if (cursor) expect(result.cursor).toEqual(cursor)
			cursor = result.cursor
			expect(read.mock.calls).toEqual([[pending], [middle], [next]])
		}
		const read = vi.fn(async (id: string) => confirmedListState(id))
		await observeDrovrSignupConfirmations({ ...input, cursor, read })
		expect(read.mock.calls.flat()).toEqual([pending, middle, next])
	})

	it('rechecks only the scheduled DOI row, leaves it queued on outage, and does not schedule it again', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const id = await doi('scheduled', '2026-11-27T13:55:00Z')
		const window = { database, tier: 'recent' as const }
		const unconfirmed = vi.fn(async (contactId: string) => ({
			...confirmedListState(contactId),
			state: 'unconfirmed' as const,
			forms: [{ formId: 'skills-newsletter', state: 'unconfirmed' as const }],
		}))
		const scheduled = vi.fn()
		await observeDrovrSignupConfirmations({
			...window,
			to: '2026-11-27T14:00:00Z',
			read: unconfirmed,
			onUnconfirmed: scheduled,
		})
		expect(scheduled).toHaveBeenCalledOnce()
		const complete = vi.fn()
		const defer = vi.fn()
		const input = {
			...window,
			to: metricsTo,
			maxReads: 1,
			rechecks: [{ position: scheduled.mock.calls[0]?.[0], complete, defer }],
			onUnconfirmed: scheduled,
		}
		const outage = await observeDrovrSignupConfirmations({
			...input,
			read: async () => ({ unavailable: 'transport' }),
		})
		expect(outage.refusal).toBeNull()
		expect(defer).toHaveBeenCalledOnce()
		expect(complete).not.toHaveBeenCalled()
		const read = vi.fn(async (contactId: string) =>
			confirmedListState(contactId),
		)
		const healthy = await observeDrovrSignupConfirmations({ ...input, read })
		expect(healthy.counts).toMatchObject({ read: 1, confirmed: 1 })
		expect(read.mock.calls.flat()).toEqual([id])
		expect(complete).toHaveBeenCalledOnce()
		expect(scheduled).toHaveBeenCalledOnce()
	})

	it('retries the same row indefinitely under a global 429 without skipping it', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const older = await doi('older', '2026-11-27T01:00:00Z')
		const newest = await doi('newest', '2026-11-27T02:00:00Z')
		const retryAt = Date.parse(metricsTo) + 60_000
		const read = vi.fn(async (id: string) =>
			id === newest
				? { unavailable: 'rate-limited' as const, httpStatus: 429, retryAt }
				: confirmedListState(id),
		)
		const onPage = vi.fn()
		const input = {
			database,
			to: metricsTo,
			tier: 'recent' as const,
			read,
			onPage,
		}
		const first = await observeDrovrSignupConfirmations(input)
		const second = await observeDrovrSignupConfirmations({
			...input,
			cursor: first.cursor,
		})
		const third = await observeDrovrSignupConfirmations({
			...input,
			cursor: second.cursor,
		})
		expect(third).toMatchObject({
			refusal: { httpStatus: 429, retryAt },
			counts: { read: 1, unavailable: 1 },
		})
		expect(third.cursor).toEqual(first.cursor)
		expect(onPage.mock.calls).toEqual([
			[first.cursor, first.refusal],
			[second.cursor, second.refusal],
			[third.cursor, third.refusal],
		])
		expect(read.mock.calls.flat()).toEqual([newest, newest, newest])
		const healthy = vi.fn(async (id: string) => confirmedListState(id))
		await observeDrovrSignupConfirmations({
			...input,
			cursor: third.cursor,
			read: healthy,
		})
		expect(healthy.mock.calls.flat()).toEqual([newest, older])
	})

	it('keeps the recent floor pinned so a slow cycle reads requests that age out before completion', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const old = await doi('aged-out', '2026-10-30T03:00:00Z')
		const first = await observeDrovrSignupConfirmations({
			database,
			tier: 'recent',
			to: '2026-11-29T12:00:00Z',
			maxReads: 0,
			read: async (id) => confirmedListState(id),
		})
		expect(first.cursor?.window?.from).toBe('2026-10-30T00:00:00.000Z')
		const read = vi.fn(async (id) => confirmedListState(id))
		const result = await observeDrovrSignupConfirmations({
			database,
			tier: 'recent',
			to: '2026-12-05T12:00:00Z',
			cursor: first.cursor,
			read,
		})
		expect(result.cursor).toBeNull()
		expect(read.mock.calls.flat()).toEqual([old])
	})

	it('holds a thrown read at the deadline and counts evidence despite stops after recovery', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const allowed = await doi('allowed', '2026-11-27T01:00:00Z')
		const stopped = await doi('stopped', '2026-11-27T02:00:00Z')
		const broken = await doi('broken', '2026-11-27T03:00:00Z')
		let clock = 0
		const stop = { createdAt: metricsTo, reason: 'unsubscribed' as const }
		const read = vi.fn(async (id: string) => {
			if (id === broken) {
				if (clock > 0) return { unavailable: 'no-contact' as const }
				clock += 90_000
				throw new Error('fixture timeout')
			}
			return {
				...confirmedListState(id),
				state: id === stopped ? ('stopped' as const) : ('confirmed' as const),
				stops: [
					{
						...stop,
						scope: id === stopped ? 'all' : 'unrelated',
					},
				],
			}
		})
		const onSubjectError = vi.fn()
		const input = {
			database,
			to: metricsTo,
			tier: 'recent' as const,
			read,
			now: () => clock,
			onSubjectError,
		}
		const first = await observeDrovrSignupConfirmations(input)
		expect(read.mock.calls.flat()).toEqual([broken])
		expect(onSubjectError).toHaveBeenCalledWith({
			contactId: broken,
			reason: 'list-state-read-failed',
		})
		const second = await observeDrovrSignupConfirmations({
			...input,
			cursor: first.cursor,
		})
		expect(second.counts.confirmed).toBe(2)
		expect(read.mock.calls.flat()).toEqual([broken, broken, stopped, allowed])
	})

	it('holds the exact row through sustained database write failures and recovers real duplicate inserts', async () => {
		const { observeDrovrSignupConfirmations } =
			await import('./drovr-signup-confirmation-metrics.server')
		const { DrizzleCaptureMarketingRepository } =
			await import('./drizzle-capture-repository')
		const { normalizeContactEvent } = await import('./normalize-contact-event')
		const [duplicate, broken, missingContact, missingIdentity, valid] =
			await Promise.all([
				doi('race-1', '2026-11-27T01:00:00Z'),
				doi('race-2', '2026-11-27T02:00:00Z'),
				doi('race-3', '2026-11-27T03:00:00Z'),
				doi('race-4', '2026-11-27T04:00:00Z'),
				doi('race-5', '2026-11-27T05:00:00Z'),
			])
		await pool.execute('DELETE FROM AI_Contact WHERE id = ?', [missingContact])
		await pool.execute('DELETE FROM AI_ProviderIdentity WHERE contactId = ?', [
			missingIdentity,
		])
		// Force the semantic key insert to fail for a reason other than a duplicate.
		await pool.query(`CREATE TRIGGER tally_confirm_failure BEFORE INSERT ON AI_ContactEvent FOR EACH ROW
			BEGIN
				IF NEW.eventType = 'skills-newsletter.confirmed' AND NEW.contactId = 'contact-race-2' THEN
					SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture insert failure';
				END IF;
			END`)
		const repository = new DrizzleCaptureMarketingRepository(database)
		const lookup = vi.spyOn(
			DrizzleCaptureMarketingRepository.prototype,
			'findContactEventBySemanticKey',
		)
		const onSubjectError = vi.fn()
		const key = `ai-hero:skills-newsletter.confirmed:${duplicate}`
		const read = vi.fn(async (contactId: string) => {
			if (contactId === duplicate) {
				await repository.createContactEvent({
					...normalizeContactEvent({
						provider: 'ai-hero',
						providerEventId: 'concurrent-confirm',
						eventType: 'skills-newsletter.confirmed',
						occurredAt: '2026-11-27T00:15:00Z',
						message: '',
					}),
					contactId,
					providerIdentityId: 'identity-race-1',
					semanticIdempotencyKey: key,
				})
			}
			return confirmedListState(contactId)
		})
		const input = {
			database,
			to: metricsTo,
			tier: 'recent' as const,
			onSubjectError,
			read,
		}
		try {
			const first = await observeDrovrSignupConfirmations(input)
			expect(first).toMatchObject({
				refusal: {},
				counts: {
					confirmed: 1,
					failed: 1,
					unavailable: 2,
					unavailableBeforeRead: 2,
				},
				unavailableByReason: { 'no-identity': 2 },
			})
			expect(first.cursor?.sweep).toMatchObject({
				after: { requestedAt: '2026-11-27T03:00:00.000Z' },
				blocked: { requestedAt: '2026-11-27T02:00:00.000Z' },
			})
			for (let remaining = 2; remaining > 0; remaining--) {
				const retry = await observeDrovrSignupConfirmations({
					...input,
					cursor: first.cursor,
				})
				expect(retry).toMatchObject({
					refusal: {},
					counts: { read: 1, confirmed: 0, failed: 1 },
				})
				expect(retry.cursor).toEqual(first.cursor)
			}
			expect(read.mock.calls.flat()).toEqual([valid, broken, broken, broken])
			expect(onSubjectError.mock.calls.slice(0, 2)).toEqual([
				[{ contactId: missingIdentity, reason: 'no-identity' }],
				[{ contactId: missingContact, reason: 'no-identity' }],
			])
			await pool.query('DROP TRIGGER tally_confirm_failure')
			const recovered = await observeDrovrSignupConfirmations({
				...input,
				cursor: first.cursor,
			})
			expect(recovered).toMatchObject({
				refusal: null,
				counts: { confirmed: 1, duplicates: 1 },
			})
			expect(read.mock.calls.flat()).toEqual([
				valid,
				broken,
				broken,
				broken,
				broken,
				duplicate,
			])
			expect(lookup).toHaveBeenCalledWith(key)
			await expect(
				repository.findContactEventBySemanticKey(key),
			).resolves.toMatchObject({ providerEventId: 'concurrent-confirm' })
			await expect(
				repository.findContactEventBySemanticKey(
					`ai-hero:skills-newsletter.confirmed:${valid}`,
				),
			).resolves.not.toBeNull()
		} finally {
			lookup.mockRestore()
			await pool.query('DROP TRIGGER IF EXISTS tally_confirm_failure')
		}
	})

	const plannedIds = (plan: {
		events: Array<{ data: { kitSubscriberId: string } }>
	}) => plan.events.map((event) => event.data.kitSubscriberId)

	/** One daily-tier run, sent events collected, Kit's pacing not waited. */
	async function reconcile(args: {
		to: string
		limit?: number
		database: Parameters<typeof reconcileSkillsConfirmations>[0]['database']
	}) {
		const events: SkillsConfirmationEvent[] = []
		const receipt = await reconcileSkillsConfirmations({
			...args,
			tier: 'daily',
			kit: { sleep: async () => {}, minStartIntervalMs: 0 },
			steps: {
				run: (_, work) => work(),
				send: async (_, event) => {
					events.push(event)
				},
			},
		})
		return { ...receipt, events }
	}

	it('skips drovr-owned contacts, so a confirmation at the back of the list is replayed', async () => {
		// The first Kit page is full of contacts drovr already owns; the
		// newest confirmations sit behind them.
		for (const id of ['1001', '1002', '1003']) await drovrOwned(confirmed(id))
		await legacyEntered(confirmed('1004'))
		// Owned only for the shadow newsletter: not entered in the skills course.
		await drovrOwned(confirmed('1005'), 'shadow-newsletter')
		await captured(confirmed('1006'))
		confirmed('1007')

		const plan = await reconcile({
			to: TO,
			limit: 3,
			database,
		})

		expect(plannedIds(plan)).toEqual(['1007', '1006', '1005'])
		expect(plan.counts).toMatchObject({
			candidates: 3,
			planned: 3,
			deferred: 0,
		})
	})

	it('never replays a signup from before the floor, only those after it', async () => {
		// Joel's call (2026-09-25): the stranded backlog is let go. A
		// confirmed, unentered subscriber who joined the form before the
		// floor is never planned; one who joined after it is.
		const beforeFloor = confirmed('9001')
		beforeFloor.addedAt = new Date(
			Date.parse(SKILLS_CONFIRMATION_RECONCILIATION_START) - 60_000,
		).toISOString()
		await captured(confirmed('9002'))
		const capturedBeforeFloor = kitActive.at(-1)!
		capturedBeforeFloor.addedAt = '2026-09-24T12:00:00.000Z'
		confirmed('9003')

		const plan = await reconcile({
			to: TO,
			database,
		})

		expect(plannedIds(plan)).toEqual(['9003'])
		expect(plan.window.from).toBe('2026-09-25T00:00:00.000Z')
	})

	it('matches the ownership event to the same contact, not any contact', async () => {
		const owner = confirmed('2001')
		await drovrOwned(owner)
		const other = confirmed('2002')
		await captured(other)
		// An assignment recorded against contact 2002 but naming contact 2001
		// is not 2002's own birth.
		await event(
			other,
			'journey.owner.assigned',
			'drovr-owner:contact-2001:value-path-skills-course',
		)

		const plan = await reconcile({
			to: TO,
			database,
		})

		expect(plannedIds(plan)).toEqual(['2002'])
	})

	it('never enters an active subscriber who opted out of AI Hero or the skills emails', async () => {
		// Kit `active` is not consent: the AI Hero and AI Skills unsubscribe
		// tags, and local unsubscribe/bounce/complaint evidence, all exclude.
		const aiHeroTagged = confirmed('4001')
		const skillsTagged = confirmed('4002')
		const unsubscribed = confirmed('4003')
		await captured(unsubscribed)
		await event(unsubscribed, 'contact.unsubscribed', 'kit-unsub:4003')
		const bounced = confirmed('4004')
		await captured(bounced)
		await event(bounced, 'contact.bounced', 'kit-bounce:4004')
		await captured(confirmed('4005'))
		await intent('contact-4005', 'unsubscribe-kit-list')
		// Complained on a contact Kit knows under another id, its address
		// stored with different case and whitespace.
		const byEmail = confirmed('4006')
		await addressOnlyContact(
			'contact-email-only',
			` ${byEmail.email.toUpperCase()} `,
		)
		await pool.query(
			"INSERT INTO AI_ContactEvent (id, contactId, providerIdentityId, provider, providerEventId, providerReference, eventType, semanticIdempotencyKey, privacyLevel, identityEvidence, payloadSummary, schemaVersion, occurredAt) VALUES ('ev-email-only', 'contact-email-only', 'identity-contact-email-only', 'kit', 'unsub-email-only', 'kit:unsub-email-only', 'contact.complained', 'k-email-only', 'internal', '{}', '{}', 1, NOW())",
		)
		// A list unsubscribe still pending (no event yet), same kind of address.
		const pending = confirmed('4008')
		await addressOnlyContact(
			'contact-pending-unsub',
			`\t${pending.email.replace('learner', 'Learner')}  `,
		)
		await intent('contact-pending-unsub', 'unsubscribe-kit-list')
		kitTagged.set('8244351', [aiHeroTagged.id])
		kitTagged.set('19251081', [skillsTagged.id])
		confirmed('4007')

		const plan = await reconcile({
			to: TO,
			database,
		})

		expect(plannedIds(plan)).toEqual(['4007'])
		// The two tagged ones are excluded at the scan, by the tags read in
		// their creation-day slices (row 211).
		expect(plan.counts).toMatchObject({
			candidates: 1,
			excludedByTag: 2,
			excludedOptedOut: 7,
			planned: 1,
		})
	})

	it('applies the shared stop rule: a later fresh double opt-in lifts an unsubscribe, never a bounce', async () => {
		const at = (row: KitRow, minutes: number) =>
			new Date(Date.parse(row.addedAt) + minutes * 60_000)
		const stamp = (
			row: KitRow,
			eventType: string,
			providerEventId: string,
			minutes: number,
		) =>
			pool.query(
				"INSERT INTO AI_ContactEvent (id, contactId, providerIdentityId, provider, providerEventId, providerReference, eventType, semanticIdempotencyKey, privacyLevel, identityEvidence, payloadSummary, schemaVersion, occurredAt) VALUES (?, ?, ?, 'kit', ?, ?, ?, ?, 'internal', '{}', '{}', 1, ?)",
				[
					randomUUID(),
					`contact-${row.id}`,
					`identity-${row.id}`,
					providerEventId,
					`kit:${providerEventId}`,
					eventType,
					`kit:${eventType}:${row.id}:${providerEventId}`,
					at(row, minutes),
				],
			)
		// Lifted: an unsubscribe event, then a confirmation.
		const lifted = confirmed('4101')
		await captured(lifted)
		await stamp(lifted, 'contact.unsubscribed', 'u-4101', 1)
		await stamp(lifted, 'contact.resubscribed', 'r-4101', 2)
		// Lifted: a drovr list unsubscribe row, then a confirmation.
		const liftedList = confirmed('4102')
		await captured(liftedList)
		await pool.query(
			"INSERT INTO AI_SideEffectIntent (id, nextActionId, contactId, provider, type, status, idempotencyKey, gates, reviewReasons, metadata, createdAt) VALUES (?, ?, 'contact-4102', 'kit', 'unsubscribe-kit-list', 'completed', ?, '{}', '[]', '{}', ?)",
			[randomUUID(), randomUUID(), randomUUID(), at(liftedList, 1)],
		)
		await stamp(liftedList, 'contact.resubscribed', 'r-4102', 2)
		// Unsubscribed again after the lift.
		const again = confirmed('4103')
		await captured(again)
		await stamp(again, 'contact.unsubscribed', 'u-4103', 1)
		await stamp(again, 'contact.resubscribed', 'r-4103', 2)
		await stamp(again, 'contact.unsubscribed', 'u2-4103', 3)
		// A bounce never lifts.
		const bounced = confirmed('4104')
		await captured(bounced)
		await stamp(bounced, 'contact.bounced', 'b-4104', 1)
		await stamp(bounced, 'contact.resubscribed', 'r-4104', 2)

		const plan = await reconcile({
			to: TO,
			database,
		})

		expect([...plannedIds(plan)].sort()).toEqual(['4101', '4102'])
		expect(plan.counts).toMatchObject({ excludedOptedOut: 2 })
	})

	it('never restarts the course for someone who already got course email', async () => {
		// In email 0's Kit sequence (individual or team path).
		kitSequences.set('2757199', [confirmed('6001').id])
		kitSequences.set('2757206', [confirmed('6002').id])
		// Finished the course, per the Kit field.
		confirmed('6003').fields = { aih_course_completed_at: '2026-09-01' }
		// A value-path send on record, under its own Kit id or by address.
		const sent = confirmed('6004')
		await captured(sent)
		await intent('contact-6004', 'send-value-path-email')
		const sentByAddress = confirmed('6005')
		await addressOnlyContact(
			'contact-sent-other-id',
			` ${sentByAddress.email.toUpperCase()}`,
		)
		await intent('contact-sent-other-id', 'send-value-path-email')
		confirmed('6006')

		const plan = await reconcile({
			to: TO,
			database,
		})

		expect(plannedIds(plan)).toEqual(['6006'])
		expect(plan.counts).toMatchObject({
			candidates: 1,
			excludedCourseHistory: 5,
		})
	})

	it('fails the run when a Contact email key is stale', async () => {
		confirmed('7001')
		await pool.query(
			"INSERT INTO AI_Contact (id, email) VALUES ('contact-stale', 'stale@example.test')",
		)

		await expect(
			reconcile({
				to: TO,
				database,
			}),
		).rejects.toThrow(ReconcilerEvidenceUnavailableError)
	})

	it.each([
		[
			'an HTTP failure',
			() => Response.json({ error: 'nope' }, { status: 403 }),
		],
		[
			'a 200 without a subscriber list',
			() => Response.json({ pagination: { has_next_page: false } }),
		],
		[
			'a malformed subscriber id',
			() =>
				Response.json({
					subscribers: [{ id: 'abc' }],
					pagination: { has_next_page: false, end_cursor: null },
				}),
		],
		[
			'a next page without a cursor',
			() =>
				Response.json({
					subscribers: [{ id: 1 }],
					pagination: { has_next_page: true, end_cursor: null },
				}),
		],
		['a body that is not JSON', () => new Response('<html>', { status: 200 })],
	])('fails closed on %s from a consent or history list', async (_, page) => {
		confirmed('8001')
		// Email 0's list failing fails the run: nobody is sent.
		kitOverride = (url) =>
			url.pathname === '/v4/sequences/2757199/subscribers' ? page() : undefined
		await expect(reconcile({ to: TO, database })).rejects.toThrow(
			ReconcilerEvidenceUnavailableError,
		)
		// The subscriber's own tags failing skips that subscriber, unsent, and
		// the run goes on (Sonnet 2, #348 S2).
		kitOverride = (url) =>
			url.pathname === '/v4/subscribers/8001/tags' ? page() : undefined
		const plan = await reconcile({ to: TO, database })
		expect(plannedIds(plan)).toEqual([])
		expect(plan.counts).toMatchObject({ tagFailed: 1, planned: 0 })
	})

	it('stops or slows on AIH_SKILLS_CONFIRMATION_RECONCILIATION_LIMIT, never above 50', async () => {
		for (let index = 0; index < 60; index++) confirmed(String(5000 + index))
		const planned = async (limit: string) => {
			vi.stubEnv('AIH_SKILLS_CONFIRMATION_RECONCILIATION_LIMIT', limit)
			const plan = await reconcile({
				to: TO,
				database,
			})
			return [plan.counts.planned, plan.limit]
		}

		expect(await planned('0')).toEqual([0, 0])
		expect(await planned('10')).toEqual([10, 10])
		expect(await planned('500')).toEqual([50, 50])
		expect(await planned('nope')).toEqual([50, 50])
	})

	it('plans at most 50 per hourly run by default', async () => {
		expect(SKILLS_CONFIRMATION_RECONCILIATION_LIMIT).toBe(50)
		for (let index = 0; index < 55; index++) confirmed(String(3000 + index))

		const plan = await reconcile({
			to: TO,
			database,
		})

		expect(plan.counts).toMatchObject({
			candidates: 55,
			planned: 50,
			deferred: 5,
		})
	})
})
