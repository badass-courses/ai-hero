import { describe, expect, it, vi } from 'vitest'

import {
	INVALID_LOGIN_EMAIL_REDIRECT,
	isOurAddress,
	isPlausibleLoginEmail,
	OUR_ADDRESS_REDIRECT,
	withLoginEmailGuard,
} from './login-email'

describe('isPlausibleLoginEmail', () => {
	it('rejects malformed addresses', () => {
		for (const bad of [
			'a@b',
			'name@gmailcom',
			'name',
			'@x.com',
			'a b@x.com',
			'a@@x.com',
			'a@x.',
			'a@.com',
			'',
			null,
		]) {
			expect(isPlausibleLoginEmail(bad), String(bad)).toBe(false)
		}
	})

	it('accepts ordinary addresses', () => {
		for (const ok of [
			'name@example.com',
			' name@example.com ',
			'a+b@mail.example.co.uk',
		]) {
			expect(isPlausibleLoginEmail(ok), ok).toBe(true)
		}
	})
})

describe('isOurAddress', () => {
	it.each([
		'someone@aihero.dev',
		' Someone@AIHERO.dev ',
		'someone+list@aihero.dev',
		'"some one"@aihero.dev',
		'someone@aihero.dev.',
		'someone@aihero.dev,',
		'Some One <someone@aihero.dev>',
		'someone@\uff41ihero.dev',
		'someone@aihero\u3002dev',
		'someone@aihero.dev\u200b',
	])('is true for %j', (email) => {
		expect(isOurAddress(email)).toBe(true)
	})

	it.each([
		'someone@mail.aihero.dev',
		'someone@aihero.dev.example.com',
		'someone@notaihero.dev',
		'someone@not-aihero.dev',
		'someone@aihero.device',
		'someone@aihero.dev-mail.com',
		'someone@aihero.dev_mail.com',
		'aihero.dev@example.com',
		'someone+aihero.dev@example.com',
		'"someone@aihero.dev"@example.com',
		'aihero.dev',
		'',
		null,
		undefined,
	])('is false for %j', (email) => {
		expect(isOurAddress(email)).toBe(false)
	})
})

describe('withLoginEmailGuard', () => {
	it('refuses a login link to our own address without calling next', async () => {
		const next = vi.fn().mockResolvedValue(true)
		const guarded = withLoginEmailGuard(next)
		await expect(
			guarded({
				user: { email: 'someone@aihero.dev' },
				email: { verificationRequest: true },
			}),
		).resolves.toBe(OUR_ADDRESS_REDIRECT)
		// The mail goes to the address asked for, not the one on the account.
		await expect(
			guarded({
				user: { email: 'reader@example.com' },
				account: { providerAccountId: 'someone@aihero.dev' },
				email: { verificationRequest: true },
			}),
		).resolves.toBe(OUR_ADDRESS_REDIRECT)
		expect(next).not.toHaveBeenCalled()
	})

	it('leaves GitHub and Discord sign-ins with our address alone', async () => {
		const next = vi.fn().mockResolvedValue(true)
		await expect(
			withLoginEmailGuard(next)({
				user: { email: 'someone@aihero.dev' },
				account: { providerAccountId: '4242' },
			}),
		).resolves.toBe(true)
	})

	it('redirects a malformed magic-link request without calling next', async () => {
		const next = vi.fn().mockResolvedValue(true)
		const guarded = withLoginEmailGuard(next)
		await expect(
			guarded({
				user: { email: 'name@gmailcom' },
				email: { verificationRequest: true },
			}),
		).resolves.toBe(INVALID_LOGIN_EMAIL_REDIRECT)
		expect(next).not.toHaveBeenCalled()
	})

	it('passes valid magic-link and non-email sign-ins through', async () => {
		const next = vi.fn().mockResolvedValue(true)
		const guarded = withLoginEmailGuard(next)
		await expect(
			guarded({
				user: { email: 'name@example.com' },
				email: { verificationRequest: true },
			}),
		).resolves.toBe(true)
		await expect(guarded({ user: { email: 'a@b' } })).resolves.toBe(true)
		expect(next).toHaveBeenCalledTimes(2)
	})
})
