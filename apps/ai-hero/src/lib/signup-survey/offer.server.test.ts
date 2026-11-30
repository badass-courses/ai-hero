import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
	SIGNUP_SURVEY_COOKIE,
	SIGNUP_SURVEY_HEADER,
	SIGNUP_SURVEY_PATH,
} from './contract'
import { readSignupSurveyToken } from './token'

const mocks = vi.hoisted(() => ({ enabled: vi.fn(), warn: vi.fn() }))
const secret = vi.hoisted(() => 'signup-survey-test-key')
vi.mock('@/env.mjs', () => ({
	env: { NEXTAUTH_SECRET: secret, NODE_ENV: 'production' },
}))
vi.mock('@/server/logger', () => ({ log: { warn: mocks.warn } }))
vi.mock('./enabled.server', () => ({ signupSurveyEnabled: mocks.enabled }))

import { withSignupSurvey } from './offer.server'

const ask = new Request('https://www.aihero.dev/subscribe', {
	headers: { [SIGNUP_SURVEY_HEADER]: '1' },
})
const resolve = vi.fn(async () => ({
	contactId: 'confirmed-contact',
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
	})

	it('keeps the successful response if the optional contact lookup fails', async () => {
		const response = Response.json({ state: 'active' })
		expect(
			await withSignupSurvey(ask, response, async () => {
				throw new Error('private DB error')
			}),
		).toBe(response)
		expect(mocks.warn.mock.calls).toEqual([['signup-survey.offer.failed']])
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
		expect(cookie).toContain('SameSite=strict')
		const proof = cookie.split(';')[0]?.slice(SIGNUP_SURVEY_COOKIE.length + 1)
		expect(
			readSignupSurveyToken({
				secret,
				proof,
				token: response.headers.get(SIGNUP_SURVEY_HEADER),
			}),
		).toMatchObject({ contactId: 'confirmed-contact', source: 'drovr' })
	})
})
