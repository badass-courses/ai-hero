import { NonRetriableError } from 'inngest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	env: {} as Record<string, string | undefined>,
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	capture: vi.fn(),
	replayOwnership: vi.fn(async () => 0),
	createFunction: vi.fn(
		(config: unknown, trigger: unknown, handler: unknown) => ({
			config,
			trigger,
			handler,
		}),
	),
}))

vi.mock('@/env.mjs', () => ({ env: mocks.env }))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: { createFunction: mocks.createFunction },
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@/lib/subscriber-marketing/contact-ownership-replay-live', () => ({
	replayLiveContactOwnership: mocks.replayOwnership,
}))
vi.mock('@/lib/subscriber-marketing/drovr-outbox-live', () => ({
	captureDrovrOutboxLive: mocks.capture,
}))

import { SYNTHETIC_PRINCIPAL_ID_PREFIX } from '@/lib/synthetic-principal'

import { drovrSignupDeliver, outboxFailedSignup } from './drovr-signup-deliver'

type Handler = (input: {
	event: { data: Record<string, unknown> }
	step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> }
	attempt?: number
	maxAttempts?: number
}) => Promise<unknown>
const handler = (drovrSignupDeliver as unknown as { handler: Handler }).handler
const step = { run: <T>(_id: string, fn: () => Promise<T>) => fn() }
const event = {
	data: {
		tenantId: 'org-aihero',
		contactId: 'contact-1',
		formId: 'skills-newsletter',
		occurredAt: '2026-09-25T07:00:00.000Z',
		submissionId: 'submission-1',
		source: { page: 'https://www.aihero.dev/skills' },
	},
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.log.error.mockReset()
	mocks.log.info.mockReset()
	Object.assign(mocks.env, {
		DROVR_DOI_FORMS: '9376133',
		DROVR_API_BASE_URL: 'https://drovr.test',
		DROVR_API_KEY_ORG_AIHERO: 'drovr_key',
	})
	vi.unstubAllGlobals()
})

describe('drovr-signup-deliver (owns the retry of POST /signups)', () => {
	it('is its own durable function with retries', () => {
		const fn = drovrSignupDeliver as unknown as {
			config: unknown
			trigger: unknown
		}
		expect(fn.config).toMatchObject({
			id: 'drovr-signup-deliver-v1',
			retries: 8,
		})
		expect(fn.trigger).toEqual({ event: 'drovr/signup.requested' })
		// A DOI signup never waits behind the bulk lane's throttle (201g).
		expect(fn.config).not.toHaveProperty('throttle')
	})

	it('records the signup and logs drovr answer, without the address', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				expect(mocks.replayOwnership).toHaveBeenCalledWith('contact-1', expect.objectContaining({
					ingestUrl: 'https://drovr.test/events', apiKey: 'drovr_key', signal: expect.any(AbortSignal),
				}), expect.any(Number))
				return Response.json({ status: 'awaiting-confirmation' })
			}),
		)
		await expect(handler({ event, step })).resolves.toEqual({
			status: 'awaiting-confirmation',
		})
		expect(mocks.log.info).toHaveBeenCalledWith(
			'drovr.signup.recorded',
			expect.objectContaining({
				contactId: 'contact-1',
				status: 'awaiting-confirmation',
			}),
		)
	})

	it.each([
		['suppressed', 'error'],
		['already-confirmed', 'info'],
		['awaiting-confirmation', 'info'],
	] as const)(
		'keeps %s final even when the %s log fails',
		async (status, level) => {
			const fetch = vi.fn(async () => Response.json({ status }))
			vi.stubGlobal('fetch', fetch)
			mocks.log[level].mockRejectedValueOnce(new Error('logger offline'))
			await expect(handler({ event, step })).resolves.toEqual({ status })
			expect(mocks.log[level]).toHaveBeenCalledWith('drovr.signup.recorded', {
				contactId: event.data.contactId,
				formId: event.data.formId,
				status,
			})
			expect(fetch).toHaveBeenCalledOnce()
			expect(mocks.capture).not.toHaveBeenCalled()
		},
	)

	it('an active stop stays stopped: drovr answers suppressed, ai-hero records it once and sends nothing else', async () => {
		const fetch = vi.fn(async () => Response.json({ status: 'suppressed' }))
		vi.stubGlobal('fetch', fetch)
		await expect(handler({ event, step })).resolves.toEqual({
			status: 'suppressed',
		})
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(fetch).toHaveBeenCalledWith(
			'https://drovr.test/signups',
			expect.anything(),
		)
		expect(mocks.capture).not.toHaveBeenCalled()
	})

	it('rethrows a retryable failure so Inngest retries', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(null, { status: 503 })),
		)
		await expect(handler({ event, step })).rejects.not.toBeInstanceOf(
			NonRetriableError,
		)
	})

	it('ends with NonRetriableError even if logging a permanent refusal fails', async () => {
		mocks.log.error.mockRejectedValueOnce(new Error('logger offline'))
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json(
					{ type: 'urn:drovr:problem:unknown-form' },
					{ status: 422 },
				),
			),
		)
		await expect(handler({ event, step })).rejects.toBeInstanceOf(
			NonRetriableError,
		)
		expect(mocks.log.error).toHaveBeenCalledWith(
			'drovr.signup.refused',
			expect.objectContaining({ httpStatus: 422 }),
		)
	})

	it('still delivers a queued signup after DROVR_DOI_FORMS is turned off', async () => {
		delete mocks.env.DROVR_DOI_FORMS
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ status: 'awaiting-confirmation' })),
		)
		await expect(handler({ event, step })).resolves.toEqual({
			status: 'awaiting-confirmation',
		})
	})

	it('keeps retrying while the deployment has no drovr config (never drops a taken signup)', async () => {
		delete mocks.env.DROVR_API_KEY_ORG_AIHERO
		await expect(handler({ event, step })).rejects.toThrow(/not configured/)
	})
})

describe('row 204: a drovr 5xx never loses a signup', () => {
	const respond = (status: number, headers: Record<string, string> = {}) =>
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({}), { status, headers })),
		)

	beforeEach(() => {
		mocks.capture.mockImplementation(async (entries: unknown[]) => ({
			status: 'outboxed',
			count: entries.length,
		}))
	})

	it.each([500, 503])(
		'retries a %i with RetryAfterError, honouring a longer Retry-After',
		async (status) => {
			respond(status, { 'retry-after': '300' })
			await expect(
				handler({ event, step, attempt: 0, maxAttempts: 9 }),
			).rejects.toMatchObject({ name: 'RetryAfterError', retryAfter: '300' })
			expect(mocks.capture).not.toHaveBeenCalled()
		},
	)

	it.each([500, 503])(
		'outboxes the signup on the last attempt of a %i and completes',
		async (status) => {
			respond(status)
			expect(
				await handler({ event, step, attempt: 8, maxAttempts: 9 }),
			).toEqual({ status: 'outboxed' })
			expect(mocks.capture).toHaveBeenCalledWith(
				[
					expect.objectContaining({
						endpoint: 'signups',
						idempotencyKey: 'submission-1',
						body: event.data,
						source: 'signup',
					}),
				],
				expect.objectContaining({ httpStatus: status }),
			)
		},
	)

	it('never outboxes a refusal, even on the last attempt', async () => {
		respond(422)
		await expect(
			handler({ event, step, attempt: 8, maxAttempts: 9 }),
		).rejects.toBeInstanceOf(NonRetriableError)
		expect(mocks.capture).not.toHaveBeenCalled()
	})

	it('backstops a dead run from onFailure, but never a refusal', async () => {
		await outboxFailedSignup(
			event.data as never,
			{ name: 'Error' },
			mocks.capture,
		)
		expect(mocks.capture).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					source: 'onFailure',
					idempotencyKey: 'submission-1',
				}),
			],
			expect.anything(),
		)
		mocks.capture.mockClear()
		await outboxFailedSignup(
			event.data as never,
			{ name: 'NonRetriableError' },
			mocks.capture,
		)
		expect(mocks.capture).not.toHaveBeenCalled()
	})
})

describe('row 204b: a synthetic test principal never reaches drovr or the outbox', () => {
	const synthetic = {
		data: { ...event.data, contactId: `${SYNTHETIC_PRINCIPAL_ID_PREFIX}run-1` },
	}

	it('skips the post, even on the last attempt, and outboxes nothing', async () => {
		const fetch = vi.fn()
		vi.stubGlobal('fetch', fetch)
		await expect(
			handler({ event: synthetic, step, attempt: 8, maxAttempts: 9 }),
		).resolves.toEqual({ status: 'skipped', reason: 'synthetic-principal' })
		expect(fetch).not.toHaveBeenCalled()
		expect(mocks.capture).not.toHaveBeenCalled()
		expect(mocks.log.info).toHaveBeenCalledWith(
			'drovr.signup.synthetic_skipped',
			expect.objectContaining({ contactId: synthetic.data.contactId }),
		)
	})

	it('never backstops a synthetic signup from onFailure', async () => {
		await outboxFailedSignup(
			synthetic.data as never,
			{ name: 'Error' },
			mocks.capture,
		)
		expect(mocks.capture).not.toHaveBeenCalled()
	})
})
