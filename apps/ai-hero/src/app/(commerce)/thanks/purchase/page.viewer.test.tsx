import {
	isValidElement,
	Suspense,
	type ReactElement,
	type ReactNode,
} from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Purchase } from '@coursebuilder/core/schemas'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getPurchaseByCheckoutSessionId: vi.fn(),
	getProduct: vi.fn(),
	getPurchaseThanksDetails: vi.fn(),
	getServerAuthSession: vi.fn(),
	getPurchaseTransferForPurchaseId: vi.fn(),
	readDelayedPaymentState: vi.fn(),
	redirect: vi.fn((to: string) => {
		throw new Error(`NEXT_REDIRECT:${to}`)
	}),
}))

vi.mock('next/headers', () => ({ headers: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
	redirect: mocks.redirect,
	notFound: vi.fn(),
}))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.test' },
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {
		getPurchaseByCheckoutSessionId: mocks.getPurchaseByCheckoutSessionId,
		getProduct: mocks.getProduct,
	},
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('./purchase-thanks-details', () => ({
	getPurchaseThanksDetails: mocks.getPurchaseThanksDetails,
}))
vi.mock('@/purchase-transfer/purchase-transfer-actions', () => ({
	cancelPurchaseTransfer: vi.fn(),
	getPurchaseTransferForPurchaseId: mocks.getPurchaseTransferForPurchaseId,
	initiatePurchaseTransfer: vi.fn(),
}))
vi.mock('@/purchase-transfer/transfer-lifecycle', () => ({
	isTransferablePurchase: () => true,
}))
vi.mock('./purchase-status-poller', () => ({
	PurchaseStatusPoller: () => <p data-poller="1">polling</p>,
}))
vi.mock('./read-delayed-payment-state', () => ({
	readDelayedPaymentState: mocks.readDelayedPaymentState,
}))
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
vi.mock('@coursebuilder/ui', async (importOriginal) => ({
	...(await importOriginal<object>()),
	Button: ({ children }: { children: ReactNode }) => (
		<button>{children}</button>
	),
}))
vi.mock('../../_components/post-purchase-arrival', () => ({
	PostPurchaseArrival: () => <i data-arrival="" />,
}))
vi.mock('../../_components/post-purchase-login-link', () => ({
	PostPurchaseLoginLink: ({ email }: { email: string }) => (
		<p data-login-link="">{email}</p>
	),
}))
vi.mock('../../_components/post-purchase-receipt', () => ({
	// Include the client components' props so the privacy assertions cover
	// the serialized data as well as the visible receipt text.
	PurchaseInviteTeam: ({ purchase }: { purchase: Purchase }) => (
		<p data-invite="">{JSON.stringify(purchase)}</p>
	),
	PurchaseInvoiceRow: ({ purchase }: { purchase: Purchase }) => (
		<p data-invoice="">{JSON.stringify(purchase)}</p>
	),
	PurchaseTransferRow: () => <p data-transfer="">transfer</p>,
}))

import ThanksPurchasePage from './page'

const BUYER_EMAIL = 'buyer@example.test'
const NOW = new Date('2026-11-28T18:00:00Z')
const EXACTLY_24_HOURS_AGO = new Date('2026-11-27T18:00:00Z')

function mockPurchaseCreatedAt(createdAt: Date) {
	mocks.getPurchaseByCheckoutSessionId.mockResolvedValue({
		id: 'purchase-1',
		productId: 'product-1',
		createdAt,
	})
}

async function render() {
	const page = await ThanksPurchasePage({
		searchParams: Promise.resolve({ session_id: 'cs_test_1', provider: 'x' }),
	})
	if (
		!isValidElement<{ children: ReactElement }>(page) ||
		page.type !== Suspense
	) {
		return renderToStaticMarkup(page)
	}
	const loaded = page.props.children
	const Loaded = loaded.type as (props: unknown) => Promise<ReactElement>
	return renderToStaticMarkup(await Loaded(loaded.props))
}

beforeEach(() => {
	vi.clearAllMocks()
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(NOW)
	mockPurchaseCreatedAt(NOW)
	mocks.getProduct.mockResolvedValue({ name: 'Synthetic course', fields: {} })
	mocks.getPurchaseThanksDetails.mockResolvedValue({
		purchase: {
			id: 'purchase-1',
			userId: 'owner-1',
			user: { email: BUYER_EMAIL },
			productId: 'product-1',
			createdAt: NOW,
			totalAmount: 199,
			status: 'Valid',
			merchantChargeId: 'charge-1',
			bulkCoupon: { id: 'coupon-1', maxUses: 5, usedCount: 0 },
			fields: { buyerEmail: BUYER_EMAIL },
		},
		email: BUYER_EMAIL,
		seatsPurchased: 5,
		purchaseType: 'NEW_BULK_COUPON',
		bulkCouponId: 'coupon-1',
		product: { name: 'Synthetic course', fields: {} },
		stripeProductName: 'Synthetic course',
		redemptionsLeft: true,
	})
	mocks.getPurchaseTransferForPurchaseId.mockResolvedValue([])
})

afterEach(() => {
	vi.useRealTimers()
})

describe('thanks page before the purchase exists', () => {
	async function renderWithoutPurchase() {
		mocks.getPurchaseByCheckoutSessionId.mockResolvedValue(null)
		const page = (await ThanksPurchasePage({
			searchParams: Promise.resolve({ session_id: 'cs_test_1', provider: 'x' }),
		})) as ReactElement
		return renderToStaticMarkup(page)
	}

	it('a paid checkout waits for its purchase as before', async () => {
		mocks.readDelayedPaymentState.mockResolvedValue({ kind: 'not_delayed' })
		const html = await renderWithoutPurchase()
		expect(html).toContain('data-poller')
		expect(mocks.readDelayedPaymentState).toHaveBeenCalledWith('cs_test_1')
	})

	it('an unpaid bank transfer says access waits on the transfer', async () => {
		mocks.readDelayedPaymentState.mockResolvedValue({
			kind: 'awaiting_payment',
			method: 'bank_transfer',
			instructionsUrl: 'https://payments.stripe.test/instructions',
		})
		const html = await renderWithoutPurchase()
		expect(html).not.toContain('data-poller')
		expect(html).toContain('data-delayed-payment="awaiting_payment"')
		expect(html).toContain('waiting for your bank transfer')
		expect(html).toContain('href="https://payments.stripe.test/instructions"')
		expect(html).toContain('mailto:support@example.test')
	})

	it('a failed delayed payment says so and offers support', async () => {
		mocks.readDelayedPaymentState.mockResolvedValue({ kind: 'payment_failed' })
		const html = await renderWithoutPurchase()
		expect(html).not.toContain('data-poller')
		expect(html).toContain('data-delayed-payment="payment_failed"')
		expect(html).toContain('mailto:support@example.test')
	})
})

describe('thanks page viewers', () => {
	it('a signed-in non-owner sees no email, invite or invoice, and nothing runs', async () => {
		mockPurchaseCreatedAt(EXACTLY_24_HOURS_AGO)
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'other-1', email: 'stranger@example.test' } },
		})
		const html = await render()
		expect(html).toContain('different account')
		expect(html).toContain('st***@example.test')
		for (const leaked of [
			BUYER_EMAIL,
			'data-login-link',
			'data-invite',
			'data-invoice',
			'data-transfer',
			'data-arrival',
			'Synthetic course',
		])
			expect(html).not.toContain(leaked)
		expect(html).toContain('Sign out')
		expect(mocks.getPurchaseTransferForPurchaseId).not.toHaveBeenCalled()
		expect(mocks.redirect).not.toHaveBeenCalled()
	})

	it('a signed-out buyer keeps the receipt and sees only a masked email just before 24 hours', async () => {
		mockPurchaseCreatedAt(new Date('2026-11-27T18:00:00.001Z'))
		mocks.getServerAuthSession.mockResolvedValue(null)
		const html = await render()
		expect(html).toContain('data-login-link')
		expect(html).toContain('data-invite')
		expect(html).toContain('data-invoice')
		expect(html).toContain('coupon-1')
		expect(html).toContain('charge-1')
		expect(html).toContain('b**@example.test')
		expect(html).not.toContain(BUYER_EMAIL)
	})

	it.each([
		[1, true],
		[5, false],
	])(
		'a signed-out buyer of %i seat(s) sees their own way in first: %s',
		async (maxUses, first) => {
			const { purchase, ...details } = await mocks.getPurchaseThanksDetails()
			mocks.getPurchaseThanksDetails.mockResolvedValue({
				...details,
				purchase: {
					...purchase,
					bulkCoupon: { ...purchase.bulkCoupon, maxUses },
				},
			})
			mocks.getServerAuthSession.mockResolvedValue(null)
			const html = await render()
			expect(html.match(/data-login-link/g)).toHaveLength(1)
			expect(
				html.indexOf('data-login-link') < html.indexOf('data-invite'),
			).toBe(first)
			expect(html.includes('Team seat ready')).toBe(first)
			expect(html.includes('Access set up')).toBe(!first)
		},
	)

	it('a signed-out viewer sees only a sign-in prompt once the purchase is 24 hours old', async () => {
		mockPurchaseCreatedAt(EXACTLY_24_HOURS_AGO)
		mocks.getServerAuthSession.mockResolvedValue(null)
		const html = await render()
		expect(html).toContain('Sign in to view your purchase')
		expect(html).toContain(
			'href="/login?callbackUrl=%2Fthanks%2Fpurchase%3Fsession_id%3Dcs_test_1"',
		)
		for (const leaked of [
			BUYER_EMAIL,
			'b**@example.test',
			'data-login-link',
			'data-invite',
			'data-invoice',
			'data-transfer',
			'data-arrival',
			'Synthetic course',
		])
			expect(html).not.toContain(leaked)
		expect(mocks.getProduct).not.toHaveBeenCalled()
		expect(mocks.getPurchaseThanksDetails).not.toHaveBeenCalled()
		expect(mocks.getPurchaseTransferForPurchaseId).not.toHaveBeenCalled()
	})

	it('the owner is sent to the welcome page even after 24 hours', async () => {
		mockPurchaseCreatedAt(EXACTLY_24_HOURS_AGO)
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'owner-1', email: BUYER_EMAIL } },
		})
		await expect(render()).rejects.toThrow('NEXT_REDIRECT:/welcome?')
	})

	it('matches the owner by purchase email when the ids differ, as welcome does', async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'other-id', email: BUYER_EMAIL.toUpperCase() } },
		})
		await expect(render()).rejects.toThrow('NEXT_REDIRECT:/welcome?')
	})
})
