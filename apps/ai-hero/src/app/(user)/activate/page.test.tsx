import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ session: vi.fn(), find: vi.fn() }))
vi.mock('@/db', () => ({
	db: { query: { deviceVerifications: { findFirst: mocks.find } } },
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
vi.mock('@/components/layout-client', () => ({ default: () => null }))
vi.mock('./_components/verifiy', () => ({ default: () => null }))
vi.mock('next/navigation', async (importOriginal) => ({
	...(await importOriginal<typeof import('next/navigation')>()),
	redirect: (url: string) => {
		throw new Error(`redirect:${url}`)
	},
}))
import {
	matchesDeviceConsent,
	mintDeviceCode,
} from '@/server/device-token-grant'
import Activate from './page'
let deviceCode: string
beforeEach(() => {
	vi.clearAllMocks()
	deviceCode = mintDeviceCode({ clientName: 'aihero-cli', scope: 'admin:all' })!
	mocks.session.mockResolvedValue({ session: { user: { id: 'u1' } } })
	mocks.find.mockResolvedValue({
		deviceCode,
		expires: new Date(Date.now() + 60_000),
	})
})
afterEach(() => {
	vi.unstubAllEnvs()
})

describe('device approval page', () => {
	it('404s before session or device lookup on preview', async () => {
		vi.stubEnv('VERCEL_ENV', 'preview')
		await expect(
			Activate({
				searchParams: Promise.resolve({ user_code: 'test-code' }),
			}),
		).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
		expect(mocks.session).not.toHaveBeenCalled()
		expect(mocks.find).not.toHaveBeenCalled()
	})

	it.each(['production', undefined])(
		'never passes the device polling secret to browser props on %s',
		async (deployment) => {
			vi.stubEnv('VERCEL_ENV', deployment ?? '')
			if (deployment === undefined) delete process.env.VERCEL_ENV
			const page = await Activate({
				searchParams: Promise.resolve({ user_code: 'test-code' }),
			})
			const props = page.props.children.props
			expect(JSON.stringify(props)).not.toContain('aih_dev_')
			expect(JSON.stringify(props)).not.toContain(deviceCode)
			expect(props).not.toHaveProperty('deviceCode')
			expect(props).toMatchObject({
				userCode: 'test-code',
				clientName: 'aihero-cli',
				scope: 'admin:all',
				consent: expect.any(String),
			})
			expect(
				matchesDeviceConsent(props.consent, 'test-code', deviceCode, 'u1'),
			).toBe(true)
			expect(
				matchesDeviceConsent(
					props.consent,
					'test-code',
					deviceCode,
					'other-user',
				),
			).toBe(false)
		},
	)
})
