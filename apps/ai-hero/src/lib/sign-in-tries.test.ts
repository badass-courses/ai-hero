import { signInTriesStore } from '@/test/sign-in-tries-store'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	createMagicLinkConfirmHandler,
	createMagicLinkGetHandler,
	createMagicLinkPostHandler,
} from '@/server/magic-link-confirmation'

import { signInTries } from './sign-in-tries'

const state = vi.hoisted(() => ({
	redis: 'up' as 'up' | 'down' | 'slow',
	calls: 0,
	store: undefined as
		| import('@/test/sign-in-tries-store').SignInTriesStore
		| undefined,
	warn: vi.fn(),
	error: vi.fn(),
}))
vi.mock('@/server/logger', () => ({
	log: { warn: state.warn, error: state.error, info: vi.fn() },
}))
vi.mock('@/server/redis-client', () => ({
	redis: {
		eval: async (script: string, keys: string[], args: (string | number)[]) => {
			state.calls++
			if (state.redis === 'down') throw new Error('redis is down')
			if (state.redis === 'slow') return new Promise(() => {})
			return state.store!.eval(script, keys, args)
		},
	},
}))

const store = signInTriesStore()
state.store = store

const SITE = 'https://example.test'
const OFFICE = '203.0.113.10'
const OTHER = '203.0.113.99'
const CONFIRM = `${SITE}/api/auth/magic-link/confirm`
const CALLBACK = `${SITE}/api/auth/callback/postmark`

/** Links that sign somebody in, each once, as Auth.js answers them. */
const good = new Set<string>()
let failing: Response | undefined
const auth = vi.fn(async (request: Request) => {
	const { searchParams } = new URL(request.url)
	await new Promise((resolve) => setImmediate(resolve))
	const to = (path: string) => Response.redirect(`${SITE}${path}`, 302)
	if (failing) return failing.clone()
	if (!good.delete(searchParams.get('token')!))
		return to('/error?error=Verification')
	// Reading the user and starting a session takes longer than a refusal.
	for (let i = 0; i < 5; i++)
		await new Promise((resolve) => setImmediate(resolve))
	return to('/welcome')
})
const options = { secret: 'test-only', siteUrl: SITE, tries: signInTries }
const confirm = createMagicLinkConfirmHandler(auth, options)
const callback = createMagicLinkPostHandler(auth, options)

type From = { address?: string; headers?: Record<string, string> }
const headersOf = ({ address = OFFICE, headers }: From) => ({
	'x-real-ip': address,
	origin: SITE,
	'content-type': 'application/x-www-form-urlencoded',
	...headers,
})
const press = (token: string, from: From = {}) =>
	confirm(
		new Request(CONFIRM, {
			method: 'POST',
			headers: headersOf(from),
			body: new URLSearchParams({
				token,
				email: `${token}@example.test`,
				callbackUrl: '/welcome?x=1',
			}),
		}),
	)
const postCallback = (token: string, from: From = {}) =>
	callback(
		new NextRequest(`${CALLBACK}?token=${token}&email=a%40example.test`, {
			method: 'POST',
			headers: headersOf(from),
		}),
	)
const pressMany = async (count: number, from: From = {}, prefix = 'wrong') => {
	const answers: Response[] = []
	for (let i = 0; i < count; i++)
		answers.push(await press(`${prefix}-${i}`, from))
	return answers
}
const where = (response: Response) => response.headers.get('location')
const signedIn = (response: Response) =>
	response.status === 302 && where(response) === `${SITE}/welcome`

beforeEach(async () => {
	vi.clearAllMocks()
	good.clear()
	failing = undefined
	state.redis = 'up'
	state.calls = 0
	await store.clear()
})
afterEach(() => {
	vi.useRealTimers()
})

describe('a school on one address', () => {
	const links = Array.from({ length: 200 }, (_, i) => `student-${i}`)

	it('signs in 200 people at the same moment', async () => {
		for (const link of links) good.add(link)
		const answers = await Promise.all(links.map((link) => press(link)))
		expect(answers.every(signedIn)).toBe(true)
		expect(await store.held(OFFICE)).toBe(0)
		expect(state.warn).not.toHaveBeenCalled()
		// Let through because nothing was refused, not because a check failed.
		expect(state.error).not.toHaveBeenCalled()
	})

	it('signs in 200 people who each press the button twice', async () => {
		for (const link of links) {
			good.add(link)
			// One press signs in; the other is refused, and is answered sooner.
			const answers = await Promise.all([press(link), press(link)])
			expect(answers.filter(signedIn)).toHaveLength(1)
			expect(answers.map(where)).toContain(`${SITE}/error?error=Verification`)
			// Coming back to it later changes nothing either.
			expect(where(await press(link))).toContain('error=Verification')
			expect(await store.held(OFFICE)).toBe(0)
		}
		expect(state.warn).not.toHaveBeenCalled()
	})

	it('still signs in after 19 links that did not work', async () => {
		await pressMany(19)
		for (const link of links) good.add(link)
		const answers = await Promise.all(links.map((link) => press(link)))
		expect(answers.every(signedIn)).toBe(true)
		expect(await store.held(OFFICE)).toBe(19)
	})
})

describe('after 20 links that did not work', () => {
	it('tries no more, and warns once without an address or a link', async () => {
		const answers = await pressMany(20)
		for (const answer of answers)
			expect(where(answer)).toBe(`${SITE}/error?error=Verification`)
		expect(auth).toHaveBeenCalledTimes(20)

		good.add('fine')
		for (const answer of [
			...(await pressMany(5, {}, 'more')),
			await press('fine'),
			await postCallback('fine'),
		]) {
			expect(answer.status).toBe(429)
			expect(answer.headers.get('retry-after')).toBe('600')
			expect(answer.headers.get('set-cookie')).toBeNull()
			expect(await answer.text()).toBe('')
		}
		expect(auth).toHaveBeenCalledTimes(20)
		expect(state.warn.mock.calls).toEqual([
			[
				'auth.refused_sign_in_limit_reached',
				{ refusedTries: 20, windowMinutes: 10 },
			],
		])
		expect(signedIn(await press('fine', { address: OTHER }))).toBe(true)
	})

	it.each([
		{ 'sec-fetch-mode': 'navigate' },
		{ accept: 'text/html,application/xhtml+xml;q=0.9' },
	] as Record<string, string>[])(
		'sends a browser to the login page (%o)',
		async (headers) => {
			await pressMany(20)
			const answer = await press('fine', { headers })
			expect(answer.status).toBe(303)
			expect(where(answer)).toBe(
				'/login?error=TooManyLinks&callbackUrl=%2Fwelcome%3Fx%3D1',
			)
			expect(auth).toHaveBeenCalledTimes(20)
		},
	)

	it('lets them in 10 minutes later, and not before', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const start = Date.now()
		await pressMany(20)
		good.add('fine')
		vi.setSystemTime(start + 10 * 60 * 1000 - 1000)
		expect((await press('fine')).status).toBe(429)
		vi.setSystemTime(start + 10 * 60 * 1000 + 1000)
		expect(signedIn(await press('fine'))).toBe(true)
	})

	it('counts the same wrong link every time', async () => {
		for (let i = 0; i < 20; i++) await press('again')
		expect((await press('again')).status).toBe(429)
	})

	it('counts an IPv6 /64 as one address', async () => {
		for (let i = 0; i < 20; i++)
			await press('wrong', { address: `2001:db8:1:2::${i + 1}` })
		const at = async (address: string) =>
			(await press('wrong', { address })).status
		expect(await at('2001:db8:1:2:ffff::9')).toBe(429)
		expect(await at('2001:db8:1:3::1')).toBe(302)
	})

	it('counts the older cookie form and the callback itself', async () => {
		const get = createMagicLinkGetHandler(auth, options)
		for (let i = 0; i < 10; i++) {
			const page = await get(
				new Request(`${CALLBACK}?token=old-${i}&email=a%40example.test`),
			)
			await confirm(
				new Request(CONFIRM, {
					method: 'POST',
					headers: {
						'x-real-ip': OFFICE,
						cookie: page.headers.get('set-cookie')!.split(';', 1)[0]!,
					},
				}),
			)
			await postCallback(`direct-${i}`)
		}
		expect(auth).toHaveBeenCalledTimes(20)
		expect((await press('wrong')).status).toBe(429)
		expect((await postCallback('wrong')).status).toBe(429)
	})

	it('counts a callback whose path has extra slashes', async () => {
		for (const path of ['callback//postmark', 'callback/postmark/']) {
			const request = (method: string) =>
				new NextRequest(`${SITE}/api/auth/${path}?token=a&email=a%40b.test`, {
					method,
					headers: headersOf({}),
				})
			await callback(request('POST'))
			const page = await createMagicLinkGetHandler(
				auth,
				options,
			)(request('GET'))
			expect(where(page)).toBe('/login/verify')
		}
		expect(await store.held(OFFICE)).toBe(2)
		expect(auth).toHaveBeenCalledTimes(2)
	})

	it('counts requests that are turned away unread', async () => {
		const noOrigin = () => {
			const headers = new Headers(headersOf({}))
			headers.delete('origin')
			return confirm(
				new Request(CONFIRM, {
					method: 'POST',
					headers,
					body: new URLSearchParams({ token: 'a', email: 'a@example.test' }),
				}),
			)
		}
		const malformed = () =>
			press('wrong', { headers: { 'content-type': 'application/json' } })
		for (let i = 0; i < 10; i++) {
			expect((await noOrigin()).status).toBe(403)
			expect((await malformed()).status).toBe(400)
		}
		expect((await noOrigin()).status).toBe(429)
		expect((await malformed()).status).toBe(429)
		expect(auth).not.toHaveBeenCalled()
	})
})

describe('what never counts', () => {
	it.each([
		{ origin: 'https://other.example' },
		{ origin: 'null' },
		{ origin: 'null', 'sec-fetch-site': 'cross-site' },
	] as Record<string, string>[])(
		'something another site makes a browser send (%o)',
		async (headers) => {
			for (let i = 0; i < 25; i++) {
				expect((await press('wrong', { headers })).status).toBe(403)
				expect((await postCallback('wrong', { headers })).status).toBe(403)
			}
			expect(auth).not.toHaveBeenCalled()
			expect(state.calls).toBe(0)
			good.add('fine')
			expect(signedIn(await press('fine'))).toBe(true)
		},
	)

	it.each([
		['an error page', Response.redirect(`${SITE}/error?error=Configuration`)],
		['no redirect at all', Response.json({ url: SITE })],
	])('a failure on our side (%s)', async (_, answer) => {
		failing = answer
		await pressMany(25)
		// Asked if any tries were left, and wrote nothing down.
		expect(state.calls).toBe(25)
		failing = undefined
		good.add('fine')
		expect(signedIn(await press('fine'))).toBe(true)
	})

	it('pressing the button too late, with no link left', async () => {
		for (let i = 0; i < 25; i++) {
			const answer = await confirm(
				new Request(CONFIRM, { method: 'POST', headers: headersOf({}) }),
			)
			expect(where(answer)).toBe('/login/verify')
		}
		expect(await store.held(OFFICE)).toBe(0)
	})

	it('any other sign-in request, which is passed on untouched', async () => {
		const other = new NextRequest(`${SITE}/api/auth/signin/postmark`, {
			method: 'POST',
			headers: { origin: 'https://other.example' },
		})
		await callback(other)
		expect(auth).toHaveBeenCalledWith(other)
		expect(state.calls).toBe(0)
	})
})

describe('when the count cannot be read', () => {
	it.each(['down', 'slow'] as const)(
		'signs people in all the same (Redis %s)',
		async (redis) => {
			await pressMany(20)
			state.redis = redis
			state.calls = 0
			good.add('fine')
			const started = Date.now()
			expect(signedIn(await press('fine'))).toBe(true)
			expect(Date.now() - started).toBeLessThan(900)
			// Waited for it once, not twice.
			expect(state.calls).toBe(1)
			expect(state.error.mock.calls).toEqual([
				[
					'auth.refused_sign_in_limit_failed',
					{ reason: redis === 'slow' ? 'timeout' : 'unavailable' },
				],
			])
		},
	)

	it('signs people in when their address is not known', async () => {
		good.add('fine')
		expect(signedIn(await press('fine', { address: 'unknown' }))).toBe(true)
		expect(state.calls).toBe(0)
	})
})

// The scripts set these, so only a real Redis can show them.
it.runIf(process.env.AIH_COUPON_TRIES_REDIS_URL)(
	'forgets everything after 10 minutes',
	async () => {
		good.add('fine')
		await press('fine')
		await pressMany(21)
		expect(state.warn).toHaveBeenCalledOnce()
		for (const key of [OFFICE, `warned:${OFFICE}`, `accepted:${OFFICE}`]) {
			const left = await store.expiresIn(key)
			expect(left).toBeGreaterThan(9 * 60 * 1000)
			expect(left).toBeLessThanOrEqual(10 * 60 * 1000)
		}
	},
)
