import { expect, it, vi } from 'vitest'

const enabled = vi.hoisted(() => vi.fn<[], Promise<boolean>>())
vi.mock('./enabled.server', () => ({ signupSurveyEnabled: enabled }))
vi.mock('@/env.mjs', () => ({ env: { NEXTAUTH_SECRET: 'test-only' } }))
vi.mock('next/cache', () => ({
	unstable_cache: (read: () => Promise<boolean>) => {
		let value: boolean | undefined
		return async () => (value ??= await read())
	},
}))

import { signupSurveyAvailableOnServer } from './availability.server'

it('fails closed for a read outage without putting false into the shared cache', async () => {
	enabled
		.mockRejectedValueOnce(new Error('flag unavailable'))
		.mockResolvedValue(true)
	await expect(signupSurveyAvailableOnServer()).resolves.toBe(false)
	await expect(signupSurveyAvailableOnServer()).resolves.toBe(true)
	await expect(signupSurveyAvailableOnServer()).resolves.toBe(true)
	expect(enabled).toHaveBeenCalledTimes(2)
})
