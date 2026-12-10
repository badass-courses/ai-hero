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
	outcome: vi.fn(),
	settle: vi.fn(),
	claim: vi.fn(),
	identity: vi.fn(),
	evidence: vi.fn(),
	sessionEmail: vi.fn(),
	signedIn: vi.fn(),
	readOwnership: vi.fn(),
	markOwnership: vi.fn(),
	attach: vi.fn(),
	hasAnswer: vi.fn(),
}))
const secret = vi.hoisted(() => 'signup-survey-test-key')
vi.mock('@/env.mjs', () => ({ env: { NEXTAUTH_SECRET: secret } }))
vi.mock('@/lib/signup-survey/enabled.server', () => ({
	signupSurveyEnabled: mocks.enabled,
}))
vi.mock('@/lib/signup-survey/answers.server', () => ({
	saveSignupSurveyAnswer: mocks.save,
	attachSignupSurveyContact: mocks.attach,
	hasSignupSurveyAnswer: mocks.hasAnswer,
}))
vi.mock('@/lib/signup-survey/request-state.server', () => ({
	admitSignupSurveyRequest: mocks.admit,
	admitSignupSurveyStepOutcome: mocks.outcome,
	settleSignupSurveyAnswer: mocks.settle,
	claimSignupSurveyTelemetry: mocks.claim,
	readSignupSurveyOwnership: mocks.readOwnership,
	markSignupSurveyOwnership: mocks.markOwnership,
}))
vi.mock('@/lib/signup-survey/answer-identity.server', async (original) => ({
	...(await original<
		typeof import('@/lib/signup-survey/answer-identity.server')
	>()),
	readKitSignupEvidence: mocks.evidence,
	resolveKitAnswerContact: mocks.identity,
	signupSurveySessionEmail: mocks.sessionEmail,
	isSignedInForDrovrSurvey: mocks.signedIn,
}))
vi.mock('@/server/logger', () => ({
	log: { info: mocks.info, warn: mocks.warn },
}))

vi.mock('@/server/with-skill', () => ({
	withSkill: <Handler>(handler: Handler) => handler,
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
		placement: 'newsletter',
	})
}

describe('signup survey endpoint', () => {
	beforeEach(() => {
		vi.resetAllMocks()
		mocks.enabled.mockResolvedValue(true)
		mocks.save.mockResolvedValue('inserted')
		const outcomes = new Map<string, string>()
		mocks.outcome.mockImplementation(async (id, step, action) => {
			const key = `${id}:${step}`
			const current = outcomes.get(key)
			if (current === 'pending') return { status: 'busy' }
			if (current)
				return { status: current === action ? 'admitted' : 'ignored' }
			outcomes.set(key, action === 'answered' ? 'pending' : action)
			return {
				status: 'admitted',
				claim: action === 'answered' ? 'pending' : undefined,
			}
		})
		mocks.settle.mockImplementation(async (id, step, claim, saved) => {
			const key = `${id}:${step}`
			if (outcomes.get(key) !== claim) return
			if (saved) outcomes.set(key, 'answered')
			else outcomes.delete(key)
		})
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
			answer,
			undefined,
		)
		mocks.save.mockResolvedValue('duplicate')
		expect((await send(a, answer)).status).toBe(204)
		expect(mocks.info.mock.calls).toEqual([
			['signup-survey.step.shown', { step: 1, placement: 'newsletter' }],
			['signup-survey.step.skipped', { step: 1, placement: 'newsletter' }],
			['signup-survey.step.answered', { step: 2, placement: 'newsletter' }],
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

	it('reuses one browser cookie and limits the current grant', async () => {
		const a = grant()
		const b = grant('contact-b')
		const cookie = `${b.cookieName}=${b.proof}`
		expect(a.cookieName).toBe(b.cookieName)
		mocks.admit.mockImplementation(async (id) => id !== a.sessionId)
		expect((await send({ token: a.token, cookie })).status).toBe(401)
		expect((await send(a)).status).toBe(429)
		expect((await send({ token: b.token, cookie })).status).toBe(204)
		expect(mocks.info.mock.calls).toEqual([
			['signup-survey.step.shown', { step: 1, placement: 'newsletter' }],
		])
		mocks.admit.mockResolvedValue(true)
		expect((await send(a)).status).toBe(204)
	})

	it('waits for server-owned Kit identity and never treats an unprovisioned grant as a contact', async () => {
		const kit = issueSignupSurveyToken({
			secret,
			source: 'kit',
			placement: 'newsletter',
		})
		const answer = { action: 'answered', step: 2, text: 'synthetic' }
		mocks.admit.mockResolvedValueOnce(false)
		expect((await send(kit, answer)).status).toBe(429)
		expect(mocks.evidence).not.toHaveBeenCalled()
		expect((await send(kit, answer)).status).toBe(425)
		expect(mocks.save).not.toHaveBeenCalled()
		expect((await send(kit)).status).toBe(204)
		expect(mocks.identity).not.toHaveBeenCalled()
		expect(mocks.warn).toHaveBeenCalledWith(
			'signup-survey.answer.evidence_pending',
			{ step: 2, placement: 'newsletter' },
		)
		mocks.evidence.mockResolvedValue({
			id: 42,
			email_address: 'reader@example.test',
		})
		mocks.identity.mockResolvedValue('local-kit-contact')
		mocks.sessionEmail.mockResolvedValue('different@example.test')
		expect((await send(kit, answer)).status).toBe(204)
		expect(mocks.identity).not.toHaveBeenCalled()
		expect(mocks.save).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'kit' }),
			answer,
			undefined,
		)
		mocks.sessionEmail.mockResolvedValue('reader@example.test')
		expect((await send(kit, answer)).status).toBe(204)
		expect(mocks.identity).toHaveBeenCalledOnce()
		expect(mocks.save).toHaveBeenLastCalledWith(
			expect.anything(),
			answer,
			'local-kit-contact',
		)
		expect(mocks.info).toHaveBeenCalledWith('signup-survey.step.answered', {
			step: 2,
			placement: 'newsletter',
			contactId: 'local-kit-contact',
		})
		expect(mocks.info).toHaveBeenLastCalledWith('signup-survey.link.attached', {
			step: 2,
			placement: 'newsletter',
			contactId: 'local-kit-contact',
			rows: 1,
		})
	})

	it('saves a Kit answer unlinked when receipt staging failed', async () => {
		const kit = issueSignupSurveyToken({
			secret,
			source: 'kit',
			placement: 'newsletter',
		})
		const answer = { action: 'answered', step: 2, text: 'synthetic' }
		mocks.evidence.mockResolvedValue('failed')
		mocks.sessionEmail.mockResolvedValue('reader@example.test')
		expect((await send(kit, answer)).status).toBe(204)
		expect(mocks.save).toHaveBeenCalledWith(
			expect.objectContaining({ sessionId: kit.sessionId, source: 'kit' }),
			answer,
			undefined,
		)
		expect(mocks.identity).not.toHaveBeenCalled()
		expect(mocks.attach).not.toHaveBeenCalled()
	})

	it.each(['answered', 'skipped'] as const)(
		'counts only the first outcome on a step, %s first',
		async (first) => {
			const a = grant()
			const answer = { action: 'answered', step: 1, role: 'team_workflows' }
			const skip = { action: 'skipped', step: 1 }
			const attempts = first === 'answered' ? [answer, skip] : [skip, answer]
			for (const attempt of attempts)
				expect((await send(a, attempt)).status).toBe(204)
			expect(mocks.info.mock.calls.map(([event]) => event)).toEqual([
				`signup-survey.step.${first}`,
			])
			expect(mocks.save).toHaveBeenCalledTimes(first === 'answered' ? 1 : 0)
		},
	)

	it('links a DOI answer only for the matching authenticated session', async () => {
		const a = grant()
		const answer = { action: 'answered', step: 2, text: 'synthetic' }
		mocks.sessionEmail.mockResolvedValue('signed-in@example.test')
		mocks.signedIn.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
		mocks.markOwnership.mockImplementation(async (_sessionId, contactId) => {
			mocks.readOwnership.mockResolvedValue(contactId)
			return 'OK'
		})
		expect((await send(a, answer)).status).toBe(204)
		expect(mocks.markOwnership).not.toHaveBeenCalled()
		expect(mocks.attach).not.toHaveBeenCalled()
		expect((await send(a, answer)).status).toBe(204)
		expect(mocks.markOwnership).toHaveBeenCalledWith(a.sessionId, 'contact-a')
		expect(mocks.attach).toHaveBeenCalledWith(
			a.sessionId,
			'contact-a',
			'skills-newsletter',
			undefined,
			{ step: 2, placement: 'newsletter' },
		)
		expect(mocks.info).toHaveBeenCalledWith('signup-survey.link.bound', {
			step: 2,
			placement: 'newsletter',
			contactId: 'contact-a',
		})
		expect(mocks.save).toHaveBeenLastCalledWith(
			expect.anything(),
			answer,
			'contact-a',
		)
	})

	it('advises waiting for the full pending lease and records a later skip if no answer committed', async () => {
		const a = grant()
		const event = { action: 'skipped', step: 2 }
		mocks.outcome.mockResolvedValueOnce({ status: 'busy' })
		const first = await send(a, event)
		expect(first.status).toBe(503)
		expect(first.headers.get('Retry-After')).toBe('30')
		expect(mocks.info).not.toHaveBeenCalled()
		expect((await send(a, event)).status).toBe(204)
		expect(mocks.info).toHaveBeenCalledWith('signup-survey.step.skipped', {
			step: 2,
			placement: 'newsletter',
		})
	})

	it('does not admit or count a late skip after SQL committed and the lease expired', async () => {
		const a = grant()
		mocks.hasAnswer.mockResolvedValueOnce(true)
		expect((await send(a, { action: 'skipped', step: 2 })).status).toBe(204)
		expect(mocks.hasAnswer).toHaveBeenCalledWith(a.sessionId, 2)
		expect(mocks.outcome).not.toHaveBeenCalled()
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('returns retryable 503 for unknown flag state without writing', async () => {
		mocks.enabled.mockRejectedValueOnce(new Error('redis unavailable'))
		expect((await send(grant())).status).toBe(503)
		expect(mocks.admit).not.toHaveBeenCalled()
		expect(mocks.save).not.toHaveBeenCalled()
		expect(mocks.warn.mock.calls.map(([kind]) => kind)).toEqual([
			'signup-survey.flag.unavailable',
		])
	})

	it.each([
		['rate_limit.unavailable', mocks.admit],
		['shown.failed', mocks.claim],
	] as const)('distinguishes %s from a failed save', async (kind, reject) => {
		reject.mockRejectedValueOnce(new Error('unavailable'))
		expect((await send(grant())).status).toBe(503)
		expect(mocks.warn.mock.calls.map(([event]) => event)).toEqual([
			`signup-survey.${kind}`,
		])
		expect(mocks.save).not.toHaveBeenCalled()
	})

	it.each(['attach', 'ownership-read', 'settle'] as const)(
		'acknowledges and counts a committed answer even if %s fails',
		async (operation) => {
			if (operation === 'attach') {
				mocks.readOwnership.mockResolvedValue('contact-a')
				mocks.attach.mockRejectedValueOnce(new Error('unavailable'))
			} else if (operation === 'ownership-read') {
				mocks.readOwnership
					.mockResolvedValueOnce(undefined)
					.mockRejectedValueOnce(new Error('unavailable'))
			} else {
				mocks.settle.mockRejectedValueOnce(new Error('unavailable'))
			}
			expect(
				(
					await send(grant(), {
						action: 'answered',
						step: 2,
						text: 'synthetic',
					})
				).status,
			).toBe(204)
			expect(mocks.info.mock.calls.map(([kind]) => kind)).toEqual([
				'signup-survey.step.answered',
				...(operation === 'attach' ? ['signup-survey.link.attached'] : []),
			])
			expect(mocks.warn.mock.calls.map(([kind]) => kind)).toEqual([
				operation === 'settle'
					? 'signup-survey.answer.settle_failed'
					: 'signup-survey.answer.link_failed',
			])
			expect(mocks.info.mock.invocationCallOrder[0]).toBeLessThan(
				mocks.warn.mock.invocationCallOrder[0]!,
			)
			expect(mocks.settle).toHaveBeenCalledOnce()
		},
	)

	it('redacts the write error and leaves the client free to retry or skip', async () => {
		mocks.save.mockRejectedValue(
			new Error('query with synthetic customer data'),
		)
		const a = grant()
		const result = await send(a, {
			action: 'answered',
			step: 2,
			text: 'synthetic answer',
		})
		expect(result.status).toBe(503)
		expect(await result.text()).toBe('')
		expect(mocks.warn.mock.calls).toEqual([
			['signup-survey.save.failed', { step: 2, placement: 'newsletter' }],
		])
		expect(mocks.info).not.toHaveBeenCalled()
		expect(mocks.settle).toHaveBeenCalledWith(a.sessionId, 2, 'pending', false)
		expect((await send(a, { action: 'skipped', step: 2 })).status).toBe(204)
		expect(mocks.info).toHaveBeenCalledWith('signup-survey.step.skipped', {
			step: 2,
			placement: 'newsletter',
		})
	})
})
