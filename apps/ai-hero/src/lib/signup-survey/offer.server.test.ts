import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SIGNUP_SURVEY_HEADER, SIGNUP_SURVEY_PATH } from './contract'
import { readSignupSurveyToken } from './token'

const mocks = vi.hoisted(() => ({
	enabled: vi.fn(),
	warn: vi.fn(),
	info: vi.fn(),
	after: vi.fn(),
	resolve: vi.fn(),
	set: vi.fn(),
}))
const secret = vi.hoisted(() => 'signup-survey-test-key')
vi.mock('@/env.mjs', () => ({
	env: { NEXTAUTH_SECRET: secret, NODE_ENV: 'production' },
}))
vi.mock('next/server', async (original) => ({
	...(await original<typeof import('next/server')>()),
	after: mocks.after,
}))
vi.mock('@/server/redis-client', () => ({ redis: { set: mocks.set } }))
vi.mock('@/db/client', () => ({ db: {} }))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {
		findProviderIdentity = vi.fn().mockResolvedValue(undefined)
	},
}))
vi.mock('@/lib/subscriber-marketing/capture-contact-event', () => ({
	resolveOrCreateCaptureIdentity: mocks.resolve,
}))
vi.mock('@/server/logger', () => ({
	log: { warn: mocks.warn, info: mocks.info },
}))
vi.mock('./enabled.server', () => ({ signupSurveyEnabled: mocks.enabled }))

import { signupSurveyKitIdentity, withSignupSurvey } from './offer.server'

const ask = new Request('https://www.aihero.dev/subscribe', {
	headers: { [SIGNUP_SURVEY_HEADER]: '1' },
})
const resolve = vi.fn(() => ({
	contactId: 'confirmed-contact',
	formId: 'skills-newsletter',
	source: 'drovr' as const,
}))

beforeEach(() => {
	vi.clearAllMocks()
	mocks.enabled.mockResolvedValue(true)
	mocks.warn.mockResolvedValue(undefined)
})

describe('offer a survey only on an opted-in surface after signup', () => {
	it('returns the original response when off or the form did not request a survey', async () => {
		const response = Response.json({ state: 'awaiting-confirmation' })
		mocks.enabled.mockResolvedValue(false)
		expect(await withSignupSurvey(ask, response, resolve)).toBe(response)
		mocks.enabled.mockResolvedValue(true)
		expect(
			await withSignupSurvey(new Request(ask.url), response, resolve),
		).toBe(response)
		expect(resolve).not.toHaveBeenCalled()
		expect(mocks.after).not.toHaveBeenCalled()
		expect(mocks.resolve).not.toHaveBeenCalled()
	})

	it('keeps the successful response if the optional contact lookup fails', async () => {
		const response = Response.json({ state: 'active' })
		expect(
			await withSignupSurvey(ask, response, () => {
				throw new Error('private DB error')
			}),
		).toBe(response)
		expect(mocks.warn.mock.calls).toEqual([['signup-survey.offer.failed']])
	})

	it('stores the Kit receipt without resolving or creating a contact', async () => {
		const subscriber = { id: 42, email_address: 'reader@example.test' }
		mocks.resolve.mockResolvedValue({
			contact: { id: 'local-kit-id', email: subscriber.email_address },
		})
		const response = await withSignupSurvey(
			ask,
			Response.json(subscriber),
			() => signupSurveyKitIdentity(subscriber),
		)
		expect(await response.json()).toEqual(subscriber)
		const cookie = response.headers.get('set-cookie')?.split(';')[0]
		const read = readSignupSurveyToken({
			secret,
			token: response.headers.get(SIGNUP_SURVEY_HEADER),
			proof: cookie?.split('=')[1],
		})
		expect(read).toMatchObject({ source: 'kit' })
		expect(JSON.stringify(read)).not.toContain(subscriber.email_address)
		expect(mocks.after).toHaveBeenCalledTimes(1)
		expect(mocks.set).not.toHaveBeenCalled()
		await mocks.after.mock.calls[0]?.[0]()
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(mocks.set).toHaveBeenCalledWith(
			`signup-survey:kit-evidence:${read?.sessionId}`,
			subscriber,
			{ ex: 900 },
		)
	})

	it('stores only Kit id and email even if a second flag read would time out', async () => {
		mocks.enabled
			.mockResolvedValueOnce(true)
			.mockImplementation(() =>
				Promise.reject(new Error('Signup survey flag read timed out')),
			)
		const subscriber = {
			id: 42,
			email_address: 'reader@example.test',
			first_name: 'Not needed',
			fields: { private: 'Not needed' },
		}
		await withSignupSurvey(ask, Response.json(subscriber), () =>
			signupSurveyKitIdentity(subscriber),
		)
		await mocks.after.mock.calls[0]?.[0]()
		expect(mocks.enabled).toHaveBeenCalledTimes(1)
		expect(mocks.set).toHaveBeenCalledOnce()
		expect(mocks.set).toHaveBeenCalledWith(
			expect.any(String),
			{ id: 42, email_address: 'reader@example.test' },
			{ ex: 900 },
		)
		expect(mocks.warn).not.toHaveBeenCalled()
	})

	it.each([undefined, 'arbitrary-value'])(
		'labels missing or unrecognized placement %s as unknown',
		async (placement) => {
			const req = new Request(ask.url, { headers: ask.headers })
			if (placement)
				req.headers.set('x-aihero-signup-survey-placement', placement)
			const response = await withSignupSurvey(
				req,
				Response.json({ ok: true }),
				resolve,
			)
			expect(response.headers.get(SIGNUP_SURVEY_HEADER)).toBeTruthy()
			expect(mocks.info).toHaveBeenCalledWith('signup-survey.offered', {
				placement: 'unknown',
			})
		},
	)

	it('marks a failed receipt write without overwriting a possibly committed receipt', async () => {
		const subscriber = { id: 42, email_address: 'reader@example.test' }
		mocks.set.mockRejectedValueOnce(new Error('upstream error'))
		await withSignupSurvey(ask, Response.json(subscriber), () =>
			signupSurveyKitIdentity(subscriber),
		)
		await mocks.after.mock.calls[0]?.[0]()
		const key = mocks.set.mock.calls[0]?.[0]
		expect(mocks.set).toHaveBeenNthCalledWith(2, key, 'failed', {
			nx: true,
			ex: 900,
		})
		expect(mocks.warn).toHaveBeenCalledWith(
			'signup-survey.evidence.write_failed',
			{ placement: 'unknown' },
		)
	})

	it('preserves every pre-existing Set-Cookie, including same names at different paths', async () => {
		const response = Response.json({ ok: true })
		response.headers.append('Set-Cookie', 'reader=signup; Path=/; HttpOnly')
		response.headers.append(
			'Set-Cookie',
			'reader=source; Path=/ref; SameSite=Lax',
		)
		const before = response.headers.getSetCookie()
		const result = await withSignupSurvey(ask, response, resolve)
		expect(result.headers.getSetCookie().slice(0, 2)).toEqual(before)
		expect(result.headers.getSetCookie()).toHaveLength(4)
		expect(result.headers.getSetCookie()[3]).toContain('Path=/confirm/submit')
	})

	it('grants the canonical contact without changing the signup body', async () => {
		const payload = { state: 'awaiting-confirmation' }
		const response = await withSignupSurvey(
			ask,
			Response.json(payload),
			resolve,
		)
		expect(await response.json()).toEqual(payload)
		expect(response.headers.get('cache-control')).toBe('no-store')
		const cookie = response.headers.get('set-cookie') ?? ''
		expect(cookie).toContain(`Path=${SIGNUP_SURVEY_PATH}`)
		expect(cookie).toContain('HttpOnly')
		expect(cookie).toContain('Secure')
		expect(cookie).toContain('SameSite=Strict')
		const proof = cookie.split(';')[0]?.split('=')[1]
		expect(
			readSignupSurveyToken({
				secret,
				proof,
				token: response.headers.get(SIGNUP_SURVEY_HEADER),
			}),
		).toMatchObject({ contactId: 'confirmed-contact', source: 'drovr' })
	})
})
