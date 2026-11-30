import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SIGNUP_SURVEY_HEADER } from '@/lib/signup-survey/contract'
import {
	issueSignupSurveyToken,
	SIGNUP_SURVEY_TTL_SECONDS,
} from '@/lib/signup-survey/token'

const mocks = vi.hoisted(() => ({
	enabled: vi.fn(),
	save: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
	admit: vi.fn(),
	claim: vi.fn(),
	identity: vi.fn(),
}))
const secret = vi.hoisted(() => 'signup-survey-test-key')
vi.mock('@/env.mjs', () => ({ env: { NEXTAUTH_SECRET: secret } }))
vi.mock('@/lib/signup-survey/enabled.server', () => ({
	signupSurveyEnabled: mocks.enabled,
}))
vi.mock('@/lib/signup-survey/answers.server', () => ({
	saveSignupSurveyAnswer: mocks.save,
}))
vi.mock('@/lib/signup-survey/request-state.server', () => ({
	admitSignupSurveyRequest: mocks.admit,
	claimSignupSurveyTelemetry: mocks.claim,
	readSignupSurveyIdentity: mocks.identity,
}))
vi.mock('@/server/logger', () => ({
	log: { info: mocks.info, warn: mocks.warn },
}))

import { POST } from './route'

function send(
	{
		token,
		proof,
		cookieName,
		cookie,
	}: { token?: string; proof?: string; cookieName?: string; cookie?: string },
	payload: unknown = { action: 'shown', step: 1 },
) {
	return POST(
		new NextRequest('https://www.aihero.dev/api/signup-survey', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				...(token && { [SIGNUP_SURVEY_HEADER]: token }),
				...((cookie || (proof && cookieName)) && {
					cookie: cookie ?? `${cookieName}=${proof}`,
				}),
			},
			body: JSON.stringify(payload),
		}),
	)
}

function grant(contactId = 'contact-a', now = Date.now()) {
	return issueSignupSurveyToken({
		secret,
		contactId,
		now,
		source: 'drovr',
		formId: 'skills-newsletter',
	})
}

describe('signup survey endpoint', () => {
	beforeEach(() => {
		vi.resetAllMocks()
		mocks.enabled.mockResolvedValue(true)
		mocks.save.mockResolvedValue('inserted')
		mocks.info.mockResolvedValue(undefined)
		mocks.warn.mockResolvedValue(undefined)
		mocks.admit.mockResolvedValue(true)
		const keys = new Set<string>()
		mocks.claim.mockImplementation(async (id, event) => {
			const key = `${id}:${event}`
			if (keys.has(key)) return false
			keys.add(key)
			return true
		})
	})

	it('refuses missing, expired, tampered and cross-contact grants', async () => {
		const a = grant()
		const b = grant('contact-b')
		const expired = grant(
			'contact-a',
			Date.now() - SIGNUP_SURVEY_TTL_SECONDS * 1000,
		)
		for (const credentials of [
			{},
			{ token: a.token },
			expired,
			{ ...a, token: a.token + 'x' },
			{ ...a, proof: b.proof },
		]) {
			expect((await send(credentials)).status).toBe(401)
		}
		expect(mocks.save).not.toHaveBeenCalled()
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('rejects a client-chosen contact or email and honors rollback for an outstanding grant', async () => {
		const a = grant()
		const answer = { action: 'answered', step: 2, text: 'synthetic answer' }
		expect((await send(a, { ...answer, contactId: 'contact-b' })).status).toBe(
			400,
		)
		expect(
			(await send(a, { ...answer, email: 'other@example.test' })).status,
		).toBe(400)
		mocks.enabled.mockResolvedValue(false)
		expect((await send(a, answer)).status).toBe(404)
		expect(mocks.save).not.toHaveBeenCalled()
	})

	it('logs steps with only contact id and step, and never counts a duplicate save as another answer', async () => {
		const a = grant()
		const answer = { action: 'answered', step: 2, text: 'synthetic answer' }
		expect((await send(a)).status).toBe(204)
		expect((await send(a, { action: 'skipped', step: 1 })).status).toBe(204)
		expect((await send(a, answer)).status).toBe(204)
		expect(mocks.save).toHaveBeenCalledWith(
			expect.objectContaining({ contactId: 'contact-a' }),
			'contact-a',
			answer,
		)
		mocks.save.mockResolvedValue('duplicate')
		expect((await send(a, answer)).status).toBe(204)
		expect(mocks.info.mock.calls).toEqual([
			['signup-survey.step.shown', { contactId: 'contact-a', step: 1 }],
			['signup-survey.step.skipped', { contactId: 'contact-a', step: 1 }],
			['signup-survey.step.answered', { contactId: 'contact-a', step: 2 }],
		])
	})

	it('counts each shown, skipped and whole-survey dismissal only once', async () => {
		const a = grant()
		for (const action of ['shown', 'skipped', 'dismissed']) {
			const event = { action, step: 1 }
			expect((await send(a, event)).status).toBe(204)
			expect((await send(a, event)).status).toBe(204)
		}
		expect((await send(a, { action: 'dismissed', step: 2 })).status).toBe(204)
		expect(mocks.info.mock.calls.map(([event]) => event)).toEqual([
			'signup-survey.step.shown',
			'signup-survey.step.skipped',
			'signup-survey.dismissed',
		])
	})

	it('keeps two grants usable in the same browser and limits by grant', async () => {
		const a = grant()
		const b = grant('contact-b')
		const cookie = `${a.cookieName}=${a.proof}; ${b.cookieName}=${b.proof}`
		expect(a.cookieName).not.toBe(b.cookieName)
		mocks.admit.mockImplementation(async (id) => id !== a.sessionId)
		expect((await send({ token: a.token, cookie })).status).toBe(429)
		expect((await send({ token: b.token, cookie })).status).toBe(204)
		expect(mocks.info.mock.calls).toEqual([
			['signup-survey.step.shown', { contactId: 'contact-b', step: 1 }],
		])
		mocks.admit.mockResolvedValue(true)
		expect((await send({ token: a.token, cookie })).status).toBe(204)
	})

	it('waits for server-owned Kit identity and never treats an unprovisioned grant as a contact', async () => {
		const kit = issueSignupSurveyToken({ secret, source: 'kit' })
		const answer = { action: 'answered', step: 2, text: 'synthetic' }
		expect((await send(kit, answer)).status).toBe(425)
		expect(mocks.admit).not.toHaveBeenCalled()
		expect(mocks.save).not.toHaveBeenCalled()
		mocks.identity.mockResolvedValue('local-kit-contact')
		expect((await send(kit, answer)).status).toBe(204)
		expect(mocks.save).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'kit' }),
			'local-kit-contact',
			answer,
		)
	})

	it('returns retryable 503 for unknown flag state without writing', async () => {
		mocks.enabled.mockRejectedValueOnce(new Error('redis unavailable'))
		expect((await send(grant())).status).toBe(503)
		expect(mocks.admit).not.toHaveBeenCalled()
		expect(mocks.save).not.toHaveBeenCalled()
	})

	it('redacts the write error and leaves the client free to retry or skip', async () => {
		mocks.save.mockRejectedValue(
			new Error('query with synthetic customer data'),
		)
		const result = await send(grant(), {
			action: 'answered',
			step: 2,
			text: 'synthetic answer',
		})
		expect(result.status).toBe(503)
		expect(await result.text()).toBe('')
		expect(mocks.warn.mock.calls).toEqual([
			['signup-survey.save.failed', { contactId: 'contact-a', step: 2 }],
		])
		expect(mocks.info).not.toHaveBeenCalled()
	})
})
