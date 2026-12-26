import { courseBuilderCoreFunctions } from '@coursebuilder/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
	transferEmailHtml,
	transferEmailText,
} from '@/purchase-transfer/transfer-email'
import { readMagicLinkFragment } from '@/server/magic-link-fragment'

import { emailProvider, loginEmailProvider } from './email-provider'
import { sendServerEmail } from './send-email'

const siteRootUrl = 'https://aihero.example.test'
const email = 'buyer@example.test'
const from = 'support@example.test'
const invoice = `${siteRootUrl}/invoices/charge-test`
const user = { id: 'user-test', email }

vi.mock('@/lib/preview-effects', () => ({ requireLiveEffect: () => {} }))
vi.mock('./signin-limits', () => ({ signInLimited: async () => false }))
vi.mock('@/db', () => ({
	rawCourseBuilderAdapter: { getUserByEmail: async () => ({ id: 'user-test' }) },
}))
vi.mock('@/env.mjs', () => ({
	env: {
		POSTMARK_API_KEY: 'fixture-postmark',
		NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.test',
	},
}))

const postmark = vi.fn(async (url: string, init: RequestInit) => {
	expect(url).toBe('https://api.postmarkapp.com/email')
	expect(init.method).toBe('POST')
	expect(new Headers(init.headers).get('X-Postmark-Server-Token')).toBe(
		'fixture-postmark',
	)
	return Response.json({ ErrorCode: 0, MessageID: 'accepted-test-message' })
})

beforeEach(() => {
	postmark.mockClear()
	vi.stubGlobal('fetch', postmark)
	vi.stubEnv('CREATE_USER_ON_LOGIN', 'false')
	vi.stubEnv('POSTMARK_API_TOKEN', 'fixture-postmark')
	vi.stubEnv('SKIP_EMAIL', 'false')
	vi.stubEnv('NEXT_PUBLIC_PRODUCT_NAME', 'AI Hero')
	vi.stubEnv('COURSEBUILDER_URL', siteRootUrl)
})

afterEach(() => {
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
})

function expectDelivery(subject: string, link: string) {
	expect(postmark).toHaveBeenCalledOnce()
	const body = postmark.mock.calls[0]?.[1].body
	if (typeof body !== 'string') throw new Error('Expected encoded mail')
	const payload: unknown = JSON.parse(body)
	expect(payload).toMatchObject({
		From: from,
		To: email,
		Subject: expect.stringContaining(subject),
		MessageStream: 'outbound',
		HtmlBody: expect.stringContaining(link),
		TextBody: expect.stringContaining(link),
	})
	return payload
}

/**
 * Every sign-in link in the mail, in both forms. What stands before the `#`
 * reaches a server and its logs, so neither the token nor the address may.
 */
function expectPrivateLinks(payload: unknown, callbackUrl: string) {
	const { HtmlBody, TextBody } = payload as Record<string, string>
	for (const body of [HtmlBody!.replaceAll('&amp;', '&'), TextBody!]) {
		const links = body.match(/https?:\/\/[^\s"'<>\])]*token=[^\s"'<>\])]*/g) ?? []
		expect(links.length).toBeGreaterThan(0)
		for (const link of links) {
			const [seen, hidden] = link.split('#')
			expect(seen).toBe(`${siteRootUrl}/login/verify`)
			expect(readMagicLinkFragment(hidden ?? '')).toEqual({
				token: expect.stringMatching(/.{16,}/),
				email,
				callbackUrl,
			})
		}
		expect(body).not.toContain('/api/auth/callback')
	}
}

it('renders and submits the login magic link to Postmark', async () => {
	const request = new Request(`${siteRootUrl}/api/auth/signin/postmark`)
	const send = loginEmailProvider.options.sendVerificationRequest
	if (!send) throw new Error('Missing app magic-link sender')
	await send({
		identifier: email,
		provider: loginEmailProvider,
		url: `${siteRootUrl}/api/auth/callback/postmark?token=test-token&email=buyer%40example.test`,
		token: 'test-token',
		expires: new Date('2035-01-01'),
		theme: { colorScheme: 'auto' },
		request,
	})
	expectDelivery('Log in to AI Hero', '/login/verify#token=test-token')
})

it('renders and submits the registered purchase receipt with its invoice link', async () => {
	const receipt = courseBuilderCoreFunctions.find(
		({ config }) => config.id === 'send-post-purchase-email',
	)
	if (typeof receipt?.handler !== 'function') {
		throw new Error('Missing Course Builder receipt handler')
	}
	const createVerificationToken = vi.fn()
	// The published handler reads only these ports for purchase and delivery.
	await receipt.handler({
		event: { data: { purchaseId: 'purchase-test' } },
		step: { run: async (_name: string, work: () => Promise<unknown>) => work() },
		db: {
			getPurchase: async () => ({
				id: 'purchase-test',
				userId: user.id,
				merchantChargeId: 'charge-test',
			}),
			getUserById: async () => user,
			getUserByEmail: async () => user,
			createVerificationToken,
		},
		siteRootUrl,
		emailProvider,
		getAuthConfig: () => ({ secret: 'fixture-auth' }),
	})
	expect(createVerificationToken).toHaveBeenCalledOnce()
	const receiptBody = expectDelivery('Thank you for Purchasing AI Hero', invoice)
	expectPrivateLinks(
		receiptBody,
		`${siteRootUrl}/welcome?purchaseId=purchase-test`,
	)
})

const transfer = `${siteRootUrl}/transfer/transfer-test`
it.each([
	[
		'transfer',
		'Accept Your Seat for AI Hero',
		transfer,
		{
			type: 'transfer' as const,
			html: transferEmailHtml,
			text: transferEmailText,
			expiresAt: new Date('2035-01-01'),
		},
	],
	['team seat', 'Log in to AI Hero', `${siteRootUrl}/welcome?purchaseId=p`, {}],
])(
	'keeps the token and the address in the %s mail out of the address bar',
	async (_, subject, callbackUrl, more) => {
		const createVerificationToken = vi.fn()
		await sendServerEmail({
			email,
			callbackUrl,
			baseUrl: siteRootUrl,
			authOptions: { secret: 'fixture-auth' } as never,
			adapter: {
				getUserByEmail: async () => user,
				createVerificationToken,
			} as never,
			emailProvider,
			...more,
		})
		expect(createVerificationToken).toHaveBeenCalledOnce()
		expectPrivateLinks(expectDelivery(subject, '/login/verify#'), callbackUrl)
	},
)
