import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ session: vi.fn(), find: vi.fn() }))
vi.mock('@/db', () => ({
	db: { query: { deviceVerifications: { findMany: mocks.find } } },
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
import { deviceVerifications } from '@/db/schema'
import { eq } from 'drizzle-orm'
import Activate from './page'
let deviceCode: string
const live = () => ({
	deviceCode,
	expires: new Date(Date.now() + 60_000),
})
const open = (user_code?: string | string[]) =>
	Activate({ searchParams: Promise.resolve({ user_code }) })
const UNKNOWN =
	'redirect:/activate/failure?message=This code is invalid or expired. Start sign-in again in your app to get a new code.'
beforeEach(() => {
	vi.clearAllMocks()
	deviceCode = mintDeviceCode({ clientName: 'aihero-cli', scope: 'admin:all' })!
	mocks.session.mockResolvedValue({ session: { user: { id: 'u1' } } })
	mocks.find.mockResolvedValue([live()])
})
afterEach(() => {
	vi.unstubAllEnvs()
})

describe('device approval page', () => {
	it('404s before session or device lookup on preview', async () => {
		vi.stubEnv('VERCEL_ENV', 'preview')
		await expect(
			Activate({
				searchParams: Promise.resolve({ user_code: '7BQA-9F3M' }),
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
				searchParams: Promise.resolve({ user_code: '7BQA-9F3M' }),
			})
			const props = page.props.children.props
			expect(JSON.stringify(props)).not.toContain('aih_dev_')
			expect(JSON.stringify(props)).not.toContain(deviceCode)
			expect(props).not.toHaveProperty('deviceCode')
			expect(props).toMatchObject({
				userCode: '7BQA-9F3M',
				clientName: 'aihero-cli',
				scope: 'admin:all',
				consent: expect.any(String),
			})
			expect(
				matchesDeviceConsent(props.consent, '7BQA-9F3M', deviceCode, 'u1'),
			).toBe(true)
			expect(
				matchesDeviceConsent(
					props.consent,
					'7BQA-9F3M',
					deviceCode,
					'other-user',
				),
			).toBe(false)
		},
	)

	it.each(['7bqa-9f3m', '7BQA9F3M', ' 7bqa 9f3m '])(
		'accepts %j and signs consent for the stored form',
		async (typed) => {
			const props = (await open(typed)).props.children.props
			expect(props.userCode).toBe('7BQA-9F3M')
			expect(
				matchesDeviceConsent(props.consent, '7BQA-9F3M', deviceCode, 'u1'),
			).toBe(true)
			expect(mocks.find).toHaveBeenCalledWith(
				expect.objectContaining({
					where: eq(deviceVerifications.userCode, '7BQA-9F3M'),
				}),
			)
		},
	)
	it.each([
		{ typed: undefined },
		{ typed: '' },
		{ typed: 'fat-firefox-64' },
		{ typed: ['7BQA-9F3M', '7BQA-9F3M'] },
	])('gives $typed the unknown-code answer, no lookup', async ({ typed }) => {
		await expect(open(typed)).rejects.toThrow(UNKNOWN)
		expect(mocks.find).not.toHaveBeenCalled()
	})
	it('gives an unknown code the same answer', async () => {
		mocks.find.mockResolvedValue([])
		await expect(open('7BQA-9F3M')).rejects.toThrow(UNKNOWN)
	})
	it('refuses a code shared by two live requests', async () => {
		mocks.find.mockResolvedValue([live(), live()])
		await expect(open('7BQA-9F3M')).rejects.toThrow(UNKNOWN)
	})
	it('shows the live request when an expired one has the same code', async () => {
		mocks.find.mockResolvedValue([
			live(),
			{ deviceCode: 'old', expires: new Date(Date.now() - 1) },
		])
		const props = (await open('7BQA-9F3M')).props.children.props
		expect(props.clientName).toBe('aihero-cli')
	})
	it.each([
		['7bqa9f3m', '7BQA-9F3M'],
		['fat-firefox-64', ''],
	])('signed out with %j, signs in first', async (typed, kept) => {
		mocks.session.mockResolvedValue({ session: null })
		await expect(open(typed)).rejects.toThrow(
			`redirect:/login?callbackUrl=/activate%3Fuser_code=${kept}&message=`,
		)
	})
})
