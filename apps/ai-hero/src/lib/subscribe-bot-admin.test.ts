import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
	const values = new Map<string, unknown>()
	return {
		values,
		refresh: vi.fn(),
		expire: vi.fn(),
		read: vi.fn(async (key: string) => values.get(key) ?? null),
	}
})
vi.mock('@/server/redis-client', () => ({
	redis: {
		get: mocks.read,
		set: async (key: string, value: unknown) => {
			mocks.values.set(key, value)
		},
	},
}))
vi.mock('next/cache', () => ({
	revalidatePath: mocks.refresh,
	revalidateTag: mocks.expire,
	unstable_cache: (fn: unknown) => fn,
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: async () => ({
		session: { user: { id: 'synthetic-admin' } },
		ability: { can: () => true },
	}),
}))
vi.mock('@/server/logger', () => ({
	log: {
		info: vi.fn(),
		warn: vi.fn().mockResolvedValue(undefined),
		error: vi.fn(),
		debug: vi.fn(),
	},
}))

import { getEnvKey } from '@/flags/flags-env'
import { redisAdapter } from '@/flags/flags-adapter'
import { signupSurveyEnabled } from './signup-survey/enabled.server'
import { toggleFlag } from '@/app/admin/flags/actions'
import {
	precomputeFlags,
	subscribeBotEnforceFlag,
	subscribeBotShadowFlag,
} from '@/flags/flags'
import {
	SUBSCRIBE_BOT_ENFORCE,
	SUBSCRIBE_BOT_SHADOW,
	SIGNUP_SURVEY_INLINE,
} from '@/flags/flag-definitions'
import { readSubscribeBotMode } from './subscribe-bot-mode.server'

describe('admin-to-subscribe flag integration', () => {
	beforeEach(() => {
		mocks.values.clear()
	})

	it('reads string values written by the real authenticated admin action', async () => {
		expect(await readSubscribeBotMode()).toBe('off')
		await toggleFlag(SUBSCRIBE_BOT_SHADOW, true)
		expect(await readSubscribeBotMode()).toBe('shadow')
		await toggleFlag(SUBSCRIBE_BOT_ENFORCE, true)
		expect(await readSubscribeBotMode()).toBe('enforce')
		await toggleFlag(SUBSCRIBE_BOT_ENFORCE, false)
		expect(await readSubscribeBotMode()).toBe('shadow')
		await toggleFlag(SUBSCRIBE_BOT_SHADOW, false)
		expect(await readSubscribeBotMode()).toBe('off')
	})

	it('uses the same key for the real admin toggle, adapter, and signup survey reader in both directions', async () => {
		for (const enabled of [true, false]) {
			mocks.refresh.mockClear()
			mocks.expire.mockClear()
			await toggleFlag(SIGNUP_SURVEY_INLINE, enabled)
			expect(mocks.expire.mock.calls).toEqual([
				['signup-survey-availability', { expire: 0 }],
			])
			expect(mocks.refresh.mock.calls).toEqual([
				['/admin/flags'],
				['/newsletter'],
				['/learn'],
				['/ai-coding-dictionary'],
				['/(content)/ai-coding-dictionary/[slug]', 'page'],
				['/lists/[slug]', 'page'],
				['/(content)/[post]', 'page'],
			])
			expect(
				await redisAdapter().decide({
					key: getEnvKey(SIGNUP_SURVEY_INLINE),
				} as never),
			).toBe(enabled)
			expect(await signupSurveyEnabled()).toBe(enabled)
		}
	})

	it('keeps an unavailable or timed-out survey flag distinct from off', async () => {
		mocks.read.mockRejectedValueOnce(new Error('redis unavailable'))
		await expect(signupSurveyEnabled()).rejects.toThrow('redis unavailable')
		vi.useFakeTimers()
		try {
			mocks.read.mockReturnValueOnce(new Promise(() => undefined))
			const assertion = expect(signupSurveyEnabled()).rejects.toThrow(
				'flag read timed out',
			)
			await vi.advanceTimersByTimeAsync(150)
			await assertion
		} finally {
			vi.useRealTimers()
		}
	})

	it('excludes both flags from precomputation', () => {
		expect(precomputeFlags).not.toContain(subscribeBotShadowFlag)
		expect(precomputeFlags).not.toContain(subscribeBotEnforceFlag)
		expect(precomputeFlags).toHaveLength(3)
	})
})
