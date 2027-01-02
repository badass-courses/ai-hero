import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RetryAfterError } from 'inngest'
import {
	denyRestrictedClaimMarketing,
	sweepRestrictedClaims,
} from './deny-restricted-claim'

const m = vi.hoisted(() => ({
	key: vi.fn(),
	owner: vi.fn(),
	contact: vi.fn(),
	coupon: vi.fn(),
	page: vi.fn(),
	fetch: vi.fn(),
	log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))
vi.mock('@/server/logger', () => ({ log: m.log }))
vi.mock('@/env.mjs', () => ({
	env: {
		MARKETING_RESTRICTED_BATCH_PREFIXES: ' ,acme-, new- ,',
		DROVR_API_BASE_URL: 'https://drovr.test',
	},
}))
vi.mock('@/lib/subscriber-marketing/drovr-shadow-emitter', () => ({
	DROVR_AUTHORITY_TENANT_ID: 'org-aihero',
	drovrApiKeyForTenant: m.key,
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (config: unknown, triggers: unknown, handler: unknown) => ({
			config,
			triggers,
			handler,
		}),
	},
}))
vi.mock('@/db', () => ({
	db: {
		select: (fields: Record<string, unknown>) => ({
			from: () => ({
				where: () => ({
					limit: fields.redeemed ? () => [{ couponId: 'coupon' }] : m.coupon,
				}),
				innerJoin: () => ({ where: () => ({ limit: m.owner }) }),
				leftJoin: () => ({
					where: () => ({ orderBy: () => ({ limit: m.page }) }),
				}),
			}),
		}),
	},
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {
		findContactByUserId = m.contact
		findContactByEmail = () => undefined
	},
}))

type Registered = {
	config: { retries: number }
	handler: (ctx: Record<string, unknown>) => Promise<unknown>
}
const event = denyRestrictedClaimMarketing as unknown as Registered
const sweep = sweepRestrictedClaims as unknown as Registered
async function run(fn = event) {
	const maxAttempts = fn.config.retries + 1
	const step = { run: (_id: string, work: () => unknown) => work() }
	for (let attempt = 0; attempt < maxAttempts; attempt++) {
		try {
			return await fn.handler({
				event: { data: { purchaseId: 'purchase' } },
				step,
				attempt,
				maxAttempts,
			})
		} catch (error) {
			if (!(error instanceof RetryAfterError)) throw error
			expect(error.retryAfter).toBe('60')
		}
	}
	throw new Error('No terminal outcome')
}
const owner = {
	userId: 'current',
	email: 'current@example.test',
	claimedAt: new Date('2026-10-02T12:00:00Z'),
}
const restricted = {
	id: 'purchase',
	couponId: 'coupon',
	fields: { batch: 'new-unseen' },
}
function resolution(status = 'resolved', contactId = 'primary') {
	return Response.json({ results: [{ index: 0, status, contactId }] })
}
function rules(name = 'set_recipient_rule') {
	return m.fetch.mock.calls
		.filter(
			([url, init]) =>
				url.endsWith('/mcp') && JSON.parse(init.body).params.name === name,
		)
		.map(([, init]) => JSON.parse(init.body).params.arguments)
}
function respond(url: string, init: RequestInit) {
	if (url.endsWith('/resolve_contacts')) return resolution()
	const { params } = JSON.parse(String(init.body))
	if (params.name === 'get_receipts') return receiptReply([])
	const rule = params.arguments
	return Response.json({
		jsonrpc: '2.0',
		id: 1,
		result: {
			isError: false,
			resultType: 'complete',
			structuredContent: { rule },
		},
	})
}
function receiptReply(receipts: unknown[]) {
	return Response.json({
		jsonrpc: '2.0',
		id: 1,
		result: {
			isError: false,
			content: [{ type: 'text', text: JSON.stringify({ receipts }) }],
		},
	})
}
function refusal(status: number) {
	return Response.json({
		jsonrpc: '2.0',
		id: 1,
		result: {
			isError: true,
			content: [
				{
					type: 'text',
					text: JSON.stringify({
						status,
						title: 'Tenant permission denied',
						type: 'urn:drovr:problem:tenant-permission-denied',
						detail: owner.email,
					}),
				},
			],
		},
	})
}
beforeEach(() => {
	vi.resetAllMocks()
	vi.stubEnv('VERCEL_ENV', 'production')
	vi.stubGlobal('fetch', m.fetch)
	m.key.mockReturnValue('key')
	m.fetch.mockImplementation(respond)
	m.log.error.mockResolvedValue(undefined)
	m.log.warn.mockResolvedValue(undefined)
	m.coupon.mockResolvedValue([restricted])
	m.page.mockResolvedValue([restricted])
	m.owner.mockResolvedValue([owner])
	m.contact.mockResolvedValue({ ...owner, id: 'primary' })
})
afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})

describe('restricted claim marketing', () => {
	const journeys = [
		'shadow-newsletter',
		'value-path-skills-course',
		'crash-course-evergreen-offer',
	]
	it.each(journeys)('exempts an earlier receipt on %s', async (journeyId) => {
		m.fetch.mockImplementation((url, init) => {
			const { params } = JSON.parse(init.body)
			if (
				params?.name === 'get_receipts' &&
				params.arguments.journey === journeyId
			)
				return receiptReply([
					{ journeyId, contactId: 'primary', at: '2026-10-02T10:59:59Z' },
				])
			return respond(url, init)
		})
		expect(await run()).toBe('earlier-joiner')
		expect(rules('get_receipts')).toEqual(
			journeys.map((journey) => ({
				journey,
				contact: 'primary',
				to: '2026-10-02T11:00:00.000Z',
				limit: 1,
			})),
		)
		expect(rules()).toHaveLength(0)
	})
	it.each([-80, 78])(
		'denies a signup %is from claim when there is no earlier history',
		async (offset) => {
			const joinedAt = owner.claimedAt.getTime() + offset * 1000
			m.fetch.mockImplementation((url, init) => {
				const { params } = JSON.parse(init.body)
				if (params?.name === 'get_receipts') {
					const { to, journey } = params.arguments
					return receiptReply(
						joinedAt < Date.parse(to)
							? [{ journeyId: journey, contactId: 'primary' }]
							: [],
					)
				}
				return respond(url, init)
			})
			expect(await run()).toBe('denied')
			expect(rules()).toHaveLength(3)
		},
	)
	it.each([
		[403, 'forbidden'],
		[429, 'unavailable'],
		[503, 'unavailable'],
		[409, 'bad-reply'],
	] as const)(
		'classifies a tool refusal %i without logging detail',
		async (status, reason) => {
			m.fetch.mockImplementation((url, init) =>
				init.headers['mcp-name'] === 'set_recipient_rule'
					? refusal(status)
					: respond(url, init),
			)
			await expect(run()).rejects.toThrow(reason)
			expect(m.log.error.mock.calls).toEqual([
				['marketing.claim_deny_incomplete', { purchaseId: 'purchase', reason }],
			])
		},
	)
	it('retries a failed receipt read without writing any rules', async () => {
		m.fetch.mockImplementation((url, init) =>
			JSON.parse(init.body).params?.arguments.journey === journeys[1]
				? refusal(503)
				: respond(url, init),
		)
		await expect(run()).rejects.toThrow('unavailable')
		expect(rules('get_receipts')).toHaveLength(12)
		expect(rules()).toHaveLength(0)
	})
	it('upserts the same three rules on replay even without a local contact', async () => {
		m.contact.mockResolvedValue(undefined)
		await run()
		await run()
		const expected = [
			'shadow-newsletter',
			'value-path-skills-course',
			'crash-course-evergreen-offer',
		].map((campaignId) => ({
			tenantId: 'org-aihero',
			campaignId,
			subject: { _tag: 'Contact', contactId: 'primary' },
			effect: 'deny',
			reason: expect.any(String),
		}))
		expect(rules()).toEqual([...expected, ...expected])
		for (const [url, init] of m.fetch.mock.calls) {
			expect(init.headers.authorization).toBe('Bearer key')
			if (url.endsWith('/mcp'))
				expect(init.headers).toMatchObject({
					'mcp-name': JSON.parse(init.body).params.name,
					'mcp-protocol-version': '2026-07-28',
				})
		}
	})
	it('skips ordinary claims on both paths', async () => {
		const ordinary = { ...restricted, fields: { batch: 'not-acme-' } }
		m.coupon.mockResolvedValue([ordinary])
		m.page.mockResolvedValue([ordinary])
		expect(await run()).toBe('ordinary')
		expect(await run(sweep)).toMatchObject({ total: 0 })
		expect(m.fetch).not.toHaveBeenCalled()
	})
	it('never writes from a preview', async () => {
		vi.stubEnv('VERCEL_ENV', 'preview')
		await run()
		await run(sweep)
		expect(m.fetch).not.toHaveBeenCalled()
	})
	it('names missing coupons without denying', async () => {
		m.coupon.mockResolvedValue([])
		expect(await run()).toBe('unknown')
		expect(m.log.warn).toHaveBeenCalledWith('marketing.claim_coupon_missing', {
			purchaseId: 'purchase',
		})
		expect(m.fetch).not.toHaveBeenCalled()
	})
	it('re-reads a transferred seat on retry after late resolution and 403', async () => {
		m.owner.mockResolvedValueOnce([{ ...owner, email: 'first@example.test' }])
		m.fetch
			.mockReturnValueOnce(resolution('missing'))
			.mockReturnValueOnce(resolution())
			.mockReturnValueOnce(new Response(null, { status: 403 }))
		expect(await run()).toBe('denied')
		expect(
			m.fetch.mock.calls
				.filter(([url]) => url.endsWith('/resolve_contacts'))
				.map(([, init]) => JSON.parse(init.body).items[0].email),
		).toEqual(['first@example.test', owner.email, owner.email])
		expect(m.log.error).not.toHaveBeenCalled()
	})
	it('distinguishes missing configuration from a malformed reply', async () => {
		m.key.mockReturnValue(undefined)
		await expect(run()).rejects.toThrow('not-configured')
		expect(m.fetch).not.toHaveBeenCalled()
		m.key.mockReturnValue('key')
		m.fetch.mockImplementation(() => Response.json({ results: [] }))
		await expect(run()).rejects.toThrow('bad-reply')
	})
	it('denies only the resolved id when the local address differs', async () => {
		m.contact.mockResolvedValue({ id: 'other', email: 'other@example.test' })
		expect(await run()).toBe('denied')
		expect(rules().map((rule) => rule.subject.contactId)).toEqual([
			'primary',
			'primary',
			'primary',
		])
		expect(m.log.warn).toHaveBeenCalledWith(
			'marketing.claim_deny_identity_mismatch',
			{ purchaseId: 'purchase' },
		)
	})
	it('fails replayably and alarms once on persistent 403', async () => {
		m.fetch.mockImplementation((url, init) =>
			init.headers['mcp-name'] === 'set_recipient_rule'
				? new Response(null, { status: 403 })
				: respond(url, init),
		)
		await expect(run()).rejects.toThrow('forbidden')
		expect(rules()).toHaveLength(12)
		expect(m.log.error.mock.calls).toEqual([
			[
				'marketing.claim_deny_incomplete',
				{ purchaseId: 'purchase', reason: 'forbidden' },
			],
		])
	})
	it('protects a matching local contact on conflict', async () => {
		m.fetch.mockReturnValueOnce(resolution('conflict'))
		expect(await run()).toBe('denied-local-on-conflict')
		expect(rules('get_receipts').map((args) => args.contact)).toEqual([
			'primary',
			'primary',
			'primary',
		])
		expect(rules()).toHaveLength(3)
		expect(m.log.error).not.toHaveBeenCalled()
	})
	it('flags an unprotected conflict and never denies an unrelated contact', async () => {
		m.contact.mockResolvedValue({ id: 'other', email: 'other@example.test' })
		m.fetch.mockImplementation(() => resolution('conflict'))
		await expect(run()).rejects.toThrow('unprotected-conflict')
		expect(rules()).toHaveLength(0)
		expect(m.log.error).toHaveBeenCalledOnce()
	})
	it('retains primary protection when only the matching local id is refused', async () => {
		m.contact.mockResolvedValue({
			id: 'other',
			email: ' CURRENT@example.test ',
		})
		m.fetch.mockImplementation((url, init) =>
			init.body.includes('"other"')
				? new Response(null, { status: 403 })
				: respond(url, init),
		)
		expect(await run()).toBe('denied')
		expect(rules().map((rule) => rule.subject.contactId)).toEqual([
			'primary',
			'primary',
			'primary',
			'other',
			'other',
			'other',
		])
		expect(m.log.warn).toHaveBeenCalledWith(
			'marketing.claim_deny_local_refused',
			{ purchaseId: 'purchase', reason: 'forbidden' },
		)
		expect(m.log.error).not.toHaveBeenCalled()
	})
	it('continues the sweep after a failure and counts each outcome', async () => {
		m.page.mockResolvedValue([restricted, { ...restricted, id: 'second' }])
		m.fetch.mockRejectedValueOnce(new Error(owner.email))
		expect(await run(sweep)).toEqual({
			total: 2,
			counts: { unavailable: 1, denied: 1 },
		})
		expect(m.log.info).not.toHaveBeenCalled()
		expect(m.log.error.mock.calls).toEqual([
			[
				'marketing.claim_deny_sweep',
				{ total: 2, counts: { unavailable: 1, denied: 1 }, unprotected: 1 },
			],
		])
		expect(rules()).toHaveLength(3)
	})
})
