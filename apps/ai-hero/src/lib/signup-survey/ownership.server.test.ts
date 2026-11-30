import { createHmac } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'

import { bindAcceptedConfirmation } from './ownership.server'
import { issueSignupSurveyToken, readSignupSurveyToken } from './token'

const mocks = vi.hoisted(() => ({
	mark: vi.fn(),
	attach: vi.fn(),
	enqueue: vi.fn(),
	enabled: vi.fn(),
	info: vi.fn().mockResolvedValue(undefined),
	warn: vi.fn().mockResolvedValue(undefined),
	secret: 'survey-test',
}))
vi.mock('@/server/logger', () => ({
	log: { info: mocks.info, warn: mocks.warn },
}))
vi.mock('@/env.mjs', () => ({ env: { NEXTAUTH_SECRET: mocks.secret } }))
vi.mock('./request-state.server', () => ({
	markSignupSurveyOwnership: mocks.mark,
}))
vi.mock('./answers.server', () => ({ attachSignupSurveyContact: mocks.attach }))
vi.mock('./enabled.server', () => ({ signupSurveyEnabled: mocks.enabled }))
vi.mock('@/lib/subscriber-marketing/survey-interest-facts-live', () => ({
	enqueueGoalInterestFact: mocks.enqueue,
}))

function acceptedToken(overrides = {}) {
	const claims = {
		c: 'contact-a',
		exp: 1796000000 + 7 * 24 * 60 * 60,
		f: 'form-a',
		iat: 1796000000,
		p: 'confirm',
		t: 'org-aihero',
		...overrides,
	}
	// Same serialization and synthetic HMAC as drovr's confirm minter.
	const body = `c1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`
	return `${body}.${createHmac('sha256', 'drovr-fixture-only').update(body).digest('base64url')}`
}

function cookie(now = Date.now()) {
	const grant = issueSignupSurveyToken({
		source: 'drovr',
		contactId: 'contact-a',
		formId: 'form-a',
		secret: mocks.secret,
		now,
	})
	return {
		sessionId: grant.sessionId,
		name: grant.cookieName,
		value: grant.confirmationValue!,
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.enabled.mockResolvedValue(true)
	mocks.mark.mockResolvedValue('OK')
})

it('matches the same grant, contact, form and tenant after provider acceptance', async () => {
	const c = cookie(Date.now() - 60 * 60 * 1000)
	await bindAcceptedConfirmation(acceptedToken(), [c])
	expect(mocks.mark.mock.calls).toEqual([[c.sessionId, 'contact-a']])
	expect(mocks.attach.mock.calls).toEqual([
		[
			c.sessionId,
			'contact-a',
			'form-a',
			mocks.enqueue,
			{ step: 1, placement: 'unknown' },
		],
	])
})

it('ignores a malformed confirmation and stale cookie before parsing when disabled', async () => {
	mocks.enabled.mockResolvedValue(false)
	await bindAcceptedConfirmation('invalid', [cookie()])
	expect(mocks.warn).not.toHaveBeenCalled()
	expect(mocks.mark).not.toHaveBeenCalled()
})

it('cannot use the confirmation credential as either half of an answer grant', () => {
	const grant = issueSignupSurveyToken({
		source: 'drovr',
		contactId: 'contact-a',
		formId: 'form-a',
		secret: mocks.secret,
	})
	expect(
		readSignupSurveyToken({
			secret: mocks.secret,
			proof: grant.proof,
			token: grant.confirmationValue!,
		}),
	).toBeNull()
	expect(
		readSignupSurveyToken({
			secret: mocks.secret,
			proof: grant.confirmationValue,
			token: grant.token,
		}),
	).toBeNull()
	expect(grant.confirmationValue).not.toContain(grant.proof)
	expect(grant.confirmationValue).not.toContain(grant.token)
})

it('keeps another browser, contact, form, expired or swapped grants local', async () => {
	const a = cookie()
	const b = cookie()
	await bindAcceptedConfirmation(acceptedToken(), [])
	await bindAcceptedConfirmation(acceptedToken({ c: 'contact-b' }), [a])
	await bindAcceptedConfirmation(acceptedToken({ f: 'form-b' }), [a])
	await bindAcceptedConfirmation(acceptedToken({ t: 'wrong-tenant' }), [a])
	await bindAcceptedConfirmation(acceptedToken(), [
		{ name: 'wrong-cookie', value: b.value },
	])
	await bindAcceptedConfirmation(acceptedToken().replace(/^c1/, 's3'), [a])
	await bindAcceptedConfirmation(acceptedToken(), [
		cookie(Date.now() - 24 * 60 * 60 * 1000),
	])
	mocks.enabled.mockResolvedValue(false)
	await bindAcceptedConfirmation(acceptedToken(), [a])
	expect(mocks.mark).not.toHaveBeenCalled()
	expect(mocks.attach).not.toHaveBeenCalled()
})
