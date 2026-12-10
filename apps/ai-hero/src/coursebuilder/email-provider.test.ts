import { readMagicLinkFragment } from '@/server/magic-link-fragment'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	adapterFindOrCreateUser: vi.fn(),
	getUserByEmail: vi.fn(),
	validate: vi.fn(),
	info: vi.fn(),
	env: {
		POSTMARK_API_KEY: 'pm',
		NEXT_PUBLIC_SUPPORT_EMAIL: 'team@example.test',
		AIH_EMAIL_VALIDATION_ENABLED: undefined as string | undefined,
	},
	findOrCreateUserWithPersonalOrg: vi.fn(),
	sendVerificationRequest: vi.fn(),
}))

vi.mock('@/db', () => ({
	rawCourseBuilderAdapter: {
		getUserByEmail: mocks.getUserByEmail,
		findOrCreateUser: mocks.adapterFindOrCreateUser,
	},
}))
vi.mock('@/env.mjs', () => ({
	env: mocks.env,
}))
vi.mock('@/lib/subscriber-marketing/drovr-email-validation', () => ({
	validateEmailWithDrovr: mocks.validate,
}))
vi.mock('@/server/logger', () => ({
	log: { info: mocks.info },
	getLogContext: () => ({ requestId: 'req-1' }),
}))
vi.mock('@/lib/find-or-create-user', () => ({
	findOrCreateUserWithPersonalOrg: mocks.findOrCreateUserWithPersonalOrg,
}))
vi.mock('@coursebuilder/email/send-verification-request', () => {
	class PostmarkSendError extends Error {
		readonly status?: number
		readonly postmarkErrorCode?: number
		constructor(options: { status?: number; postmarkErrorCode?: number }) {
			super(`Postmark request failed with status ${options.status}`)
			this.status = options.status
			this.postmarkErrorCode = options.postmarkErrorCode
			this.name = 'PostmarkSendError'
		}
	}
	return {
		PostmarkSendError,
		sendVerificationRequest: mocks.sendVerificationRequest,
	}
})
vi.mock('next-auth/providers/postmark', () => ({
	default: (options: unknown) => ({ id: 'postmark', options }),
}))

import { PostmarkSendError } from '@coursebuilder/email/send-verification-request'

import {
	emailProvider,
	EmailRejectedError,
	loginEmailProvider,
	magicLinkIdentity,
} from './email-provider'

beforeEach(() => {
	vi.clearAllMocks()
	mocks.env.AIH_EMAIL_VALIDATION_ENABLED = undefined
	mocks.getUserByEmail.mockResolvedValue(null)
	mocks.validate.mockResolvedValue({
		verdict: 'accept',
		policyVersion: 'test-policy',
	})
	mocks.info.mockResolvedValue(undefined)
})

describe('email validation gate', () => {
	it.each([
		undefined,
		'another@other.example.test',
		'person@other.example.test@invalid',
		'person@<script>.test',
	])(
		'keeps unsafe or non-domain suggestions out of the public code: %s',
		(suggestion) => {
			expect(
				new EmailRejectedError('person@example.test', suggestion).code,
			).toBe('EmailRejected')
		},
	)
	const send = async () =>
		emailProvider.options!.sendVerificationRequest!({
			identifier: 'person@example.test',
			url: 'https://www.aihero.dev/api/auth/callback/postmark?token=test&email=person%40example.test',
		} as any)
	it('resolves drovr like the other clients when only the shadow ingest URL is set', async () => {
		Object.assign(mocks.env, {
			AIH_EMAIL_VALIDATION_ENABLED: 'true',
			DROVR_SHADOW_INGEST_URL: 'https://drovr.example.test/shadow/ingest',
			DROVR_API_KEY_ORG_AIHERO: 'tenant-key',
		})
		try {
			await send()
			expect(mocks.validate).toHaveBeenCalledWith('person@example.test', {
				baseUrl: 'https://drovr.example.test',
				apiKey: 'tenant-key',
			})
		} finally {
			delete (mocks.env as Record<string, unknown>).DROVR_SHADOW_INGEST_URL
			delete (mocks.env as Record<string, unknown>).DROVR_API_KEY_ORG_AIHERO
		}
	})
	it('blocks a new rejected email before identity creation or sending', async () => {
		mocks.env.AIH_EMAIL_VALIDATION_ENABLED = 'true'
		mocks.validate.mockResolvedValue({
			verdict: 'reject',
			reason: 'disposable_domain',
			suggestion: 'person@other.example.test',
			policyVersion: 'test-policy',
		})
		const error = await send().catch((error) => error)
		expect(error.type).toBe('CredentialsSignin')
		expect(error.code).toBe('EmailRejected:other.example.test')
		expect(error.kind).toBe('error')
		expect(mocks.sendVerificationRequest).not.toHaveBeenCalled()
		expect(mocks.findOrCreateUserWithPersonalOrg).not.toHaveBeenCalled()
		expect(mocks.info).toHaveBeenCalledOnce()
		expect(mocks.info).toHaveBeenCalledWith('email_validation.decision', {
			app: 'ai-hero',
			provider: 'drovr',
			surface: 'magic_link_login',
			mode: 'enforce',
			outcome: 'reject',
			verdict: 'reject',
			reason: 'disposable_domain',
			would_block: true,
			blocked: true,
			fail_reason: null,
			http_status: null,
			skip_reason: null,
			has_suggestion: true,
			policy_version: 'test-policy',
			email_domain: 'example.test',
			duration_ms: expect.any(Number),
			request_id: 'req-1',
			email_hash: expect.stringMatching(/^[0-9a-f]{12}$/),
		})
		expect(JSON.stringify(mocks.info.mock.calls)).not.toContain('person@')
		expect(JSON.stringify(mocks.info.mock.calls)).not.toContain('other.example')
	})
	it.each(['accept', 'unknown'])('continues for %s', async (verdict) => {
		mocks.env.AIH_EMAIL_VALIDATION_ENABLED = 'true'
		mocks.validate.mockResolvedValue({ verdict })
		await send()
		expect(mocks.sendVerificationRequest).toHaveBeenCalledOnce()
		expect(mocks.info).toHaveBeenCalledWith(
			'email_validation.decision',
			expect.objectContaining({
				verdict,
				outcome: verdict === 'accept' ? 'accept' : 'fail_open',
				blocked: false,
				would_block: false,
			}),
		)
	})
	it.each(['timeout', 'http_error', 'missing_config'])(
		'logs why a check came back unknown: %s',
		async (error) => {
			mocks.env.AIH_EMAIL_VALIDATION_ENABLED = 'true'
			mocks.validate.mockResolvedValue({ verdict: 'unknown', error })
			await send()
			expect(mocks.info).toHaveBeenCalledWith(
				'email_validation.decision',
				expect.objectContaining({
					verdict: 'unknown',
					fail_reason: error,
					outcome: 'fail_open',
					policy_version: null,
				}),
			)
			expect(mocks.info).toHaveBeenCalledOnce()
		},
	)
	it('gives the same address the same hash however it is typed', async () => {
		const { emailLogHash } = await import('./email-provider')
		const hash = await emailLogHash('Person@Example.test ')
		expect(hash).toBe(await emailLogHash('person@example.test'))
		expect(hash).not.toBe(await emailLogHash('someone@example.test'))
	})
	it.each([
		{
			verdict: 'reject',
			reason: 'disposable_domain',
			policyVersion: 'test-policy',
		},
		{ verdict: 'unknown', error: 'timeout' },
		{ verdict: 'unknown', error: 'request_failed' },
	])('ignores $verdict/$error for existing users', async (result) => {
		mocks.env.AIH_EMAIL_VALIDATION_ENABLED = 'true'
		mocks.getUserByEmail.mockResolvedValue({ id: 'u1' })
		mocks.validate.mockResolvedValue(result)
		await send()
		expect(mocks.validate).toHaveBeenCalledOnce()
		expect(mocks.sendVerificationRequest).toHaveBeenCalledOnce()
		expect(mocks.info).toHaveBeenCalledOnce()
		expect(mocks.info).toHaveBeenCalledWith(
			'email_validation.decision',
			expect.objectContaining({
				verdict: result.verdict,
				outcome: 'skipped',
				skip_reason: 'existing_user',
				would_block: result.verdict === 'reject',
				blocked: false,
			}),
		)
	})
	it.each([null, { id: 'u1' }])(
		'starts both reads together and awaits validation for user %j',
		async (user) => {
			mocks.env.AIH_EMAIL_VALIDATION_ENABLED = 'true'
			let resolveUser!: (value: unknown) => void
			let resolveValidation!: (value: unknown) => void
			mocks.getUserByEmail.mockReturnValue(
				new Promise((resolve) => {
					resolveUser = resolve
				}),
			)
			mocks.validate.mockReturnValue(
				new Promise((resolve) => {
					resolveValidation = resolve
				}),
			)
			const pending = send()
			expect(mocks.getUserByEmail).toHaveBeenCalledOnce()
			expect(mocks.validate).toHaveBeenCalledOnce()
			resolveUser(user)
			await Promise.resolve()
			expect(mocks.sendVerificationRequest).not.toHaveBeenCalled()
			resolveValidation({ verdict: 'accept', policyVersion: 'test-policy' })
			await pending
			expect(mocks.sendVerificationRequest).toHaveBeenCalledOnce()
			expect(mocks.info).toHaveBeenCalledOnce()
		},
	)
	it.each([undefined, 'false', 'TRUE'])(
		'skips when flag is %s',
		async (flag) => {
			mocks.env.AIH_EMAIL_VALIDATION_ENABLED = flag
			await send()
			expect(mocks.getUserByEmail).not.toHaveBeenCalled()
			expect(mocks.validate).not.toHaveBeenCalled()
			expect(mocks.sendVerificationRequest).toHaveBeenCalledOnce()
		},
	)
})

describe('preview login verification sink', () => {
	const params: Parameters<
		typeof loginEmailProvider.sendVerificationRequest
	>[0] = {
		identifier: 'qa@example.test',
		url: 'https://preview.example.test/api/auth/callback/postmark?token=fixture-token&email=qa%40example.test',
		token: 'fixture-token',
		expires: new Date(0),
		provider: loginEmailProvider,
		theme: {},
		request: new Request(
			'https://preview.example.test/api/auth/signin/postmark',
		),
	}

	it('returns success without delivery, identity lookup, or secrets in the log', async () => {
		vi.stubEnv('VERCEL_ENV', 'preview')
		mocks.env.AIH_EMAIL_VALIDATION_ENABLED = 'true'
		const info = vi.spyOn(console, 'info').mockImplementation(() => {})
		try {
			await expect(
				loginEmailProvider.options.sendVerificationRequest(params),
			).resolves.toBeUndefined()
			expect(info.mock.calls).toEqual([
				['preview: verification email sink', 'example.test'],
			])
			expect(mocks.sendVerificationRequest).not.toHaveBeenCalled()
			expect(mocks.getUserByEmail).not.toHaveBeenCalled()
			expect(mocks.validate).not.toHaveBeenCalled()
			expect(mocks.info).not.toHaveBeenCalled()
			await expect(
				emailProvider.options?.sendVerificationRequest?.(params),
			).rejects.toThrow('Unavailable on preview')
			expect(mocks.sendVerificationRequest).not.toHaveBeenCalled()
		} finally {
			info.mockRestore()
			vi.unstubAllEnvs()
		}
	})

	it.each(['production', undefined])(
		'keeps existing delivery on %s',
		async (deployment) => {
			vi.stubEnv('VERCEL_ENV', deployment ?? '')
			if (deployment === undefined) delete process.env.VERCEL_ENV
			try {
				await loginEmailProvider.options.sendVerificationRequest(params)
				expect(mocks.sendVerificationRequest).toHaveBeenCalledOnce()
				expect(mocks.sendVerificationRequest).toHaveBeenCalledWith(
					expect.objectContaining({
						identifier: params.identifier,
						url: expect.stringContaining('/login/verify#'),
					}),
					magicLinkIdentity,
				)
			} finally {
				vi.unstubAllEnvs()
			}
		},
	)
})

describe('magic-link identity port', () => {
	it('limits requested login links to one hour without shortening buyer emails', () => {
		expect(loginEmailProvider.maxAge).toBe(3600)
		expect(loginEmailProvider.options.maxAge).toBe(3600)
		expect(emailProvider.options?.maxAge).toBe(86400)
	})

	it('mints first-time recipients through the personal-org boundary', async () => {
		mocks.findOrCreateUserWithPersonalOrg.mockResolvedValue({
			user: { id: 'u1', email: 'new@example.test' },
			isNewUser: true,
		})

		const result = await magicLinkIdentity.findOrCreateUser('new@example.test')

		expect(result.user.id).toBe('u1')
		expect(mocks.findOrCreateUserWithPersonalOrg).toHaveBeenCalledWith(
			'new@example.test',
			undefined,
		)
		expect(mocks.adapterFindOrCreateUser).not.toHaveBeenCalled()
	})

	it('hands that port to sendVerificationRequest', async () => {
		const options = (
			emailProvider as unknown as {
				options: { sendVerificationRequest: (p: unknown) => Promise<void> }
			}
		).options
		const params = {
			identifier: 'new@example.test',
			url: 'https://www.aihero.dev/api/auth/callback/postmark?callbackUrl=https%3A%2F%2Fwww.aihero.dev%2Fwelcome&token=one-time-token&email=new%40example.test',
		}

		await options.sendVerificationRequest(params)

		expect(mocks.sendVerificationRequest).toHaveBeenCalledWith(
			expect.objectContaining({ identifier: 'new@example.test' }),
			magicLinkIdentity,
		)
	})

	it('emails a fragment link with no secrets in the query string', async () => {
		mocks.sendVerificationRequest.mockClear()
		const options = (
			emailProvider as unknown as {
				options: { sendVerificationRequest: (p: unknown) => Promise<void> }
			}
		).options

		await options.sendVerificationRequest({
			identifier: 'new@example.test',
			url: 'https://www.aihero.dev/api/auth/callback/postmark?callbackUrl=https%3A%2F%2Fwww.aihero.dev%2Fwelcome&token=one-time-token&email=new%40example.test',
		})

		const sent = new URL(
			mocks.sendVerificationRequest.mock.calls[0]![0].url as string,
		)
		expect(sent.pathname).toBe('/login/verify')
		expect(sent.search).toBe('')
		expect(sent.toString()).not.toMatch(/\?[^#]*(token|email|callbackUrl)=/)
		expect(readMagicLinkFragment(sent.hash)).toEqual({
			token: 'one-time-token',
			email: 'new@example.test',
			callbackUrl: 'https://www.aihero.dev/welcome',
		})
	})
})

describe('inactive recipient', () => {
	type Provider = {
		options: { sendVerificationRequest: (p: unknown) => Promise<void> }
	}
	const send = () =>
		(emailProvider as unknown as Provider).options.sendVerificationRequest({
			identifier: 'person@example.test',
			url: 'https://www.aihero.dev/api/auth/callback/postmark?token=one-time-token&email=person%40example.test',
		})

	it('turns Postmark ErrorCode 406 into a client-safe CredentialsSignin on the error page', async () => {
		mocks.sendVerificationRequest.mockRejectedValueOnce(
			new PostmarkSendError({ status: 422, postmarkErrorCode: 406 }),
		)

		const error: any = await send().catch((e) => e)

		expect(error.type).toBe('CredentialsSignin')
		expect(error.code).toBe('EmailInactive')
		expect(error.kind).toBe('error')
		expect(JSON.stringify([error.message, error.code])).not.toContain('person@')
	})

	it('leaves other Postmark failures as they were', async () => {
		mocks.sendVerificationRequest.mockRejectedValueOnce(
			new PostmarkSendError({ status: 422, postmarkErrorCode: 300 }),
		)

		const error: any = await send().catch((e) => e)

		expect(error.message).toBe('Postmark request failed with status 422')
		expect(error.code).toBeUndefined()
	})

	it('finds a 406 PostmarkSendError wrapped as a cause', async () => {
		mocks.sendVerificationRequest.mockRejectedValueOnce(
			new Error('wrapped', {
				cause: new PostmarkSendError({ status: 422, postmarkErrorCode: 406 }),
			}),
		)

		const error: any = await send().catch((e) => e)

		expect(error.code).toBe('EmailInactive')
	})

	it('leaves non-Postmark failures as they were', async () => {
		mocks.sendVerificationRequest.mockRejectedValueOnce(new Error('boom'))

		await expect(send()).rejects.toThrow('boom')
	})
})
