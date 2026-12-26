import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getPurchaseWithUser: vi.fn(),
	getProduct: vi.fn(),
	getProductResources: vi.fn(),
	getPurchaseDetails: vi.fn(),
	getServerAuthSession: vi.fn(),
	redirect: vi.fn((to: string) => {
		throw new Error(`NEXT_REDIRECT:${to}`)
	}),
}))

vi.mock('next/headers', () => ({ headers: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('next/link', () => ({ default: () => null }))
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
vi.mock('@coursebuilder/ui', () => ({
	Button: ({ children }: { children: ReactNode }) => (
		<button>{children}</button>
	),
}))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/db', () => ({
	db: {},
	courseBuilderAdapter: {
		getPurchaseWithUser: mocks.getPurchaseWithUser,
		getProduct: mocks.getProduct,
		getProductResources: mocks.getProductResources,
		getPurchaseDetails: mocks.getPurchaseDetails,
	},
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/coursebuilder/stripe-provider', () => ({ stripeProvider: {} }))
vi.mock('@/lib/subscriptions', () => ({ getSubscription: vi.fn() }))
vi.mock('@/lib/users', () => ({
	discordAccountsForCurrentUser: vi.fn(),
	githubAccountsForCurrentUser: vi.fn(),
}))
vi.mock('@/lib/buy-path/read-context', () => ({
	purchaseBuyPathContext: vi.fn(async () => null),
}))
vi.mock('@/purchase-transfer/purchase-transfer-actions', () => ({
	cancelPurchaseTransfer: vi.fn(),
	getPurchaseTransferForPurchaseId: vi.fn(),
	initiatePurchaseTransfer: vi.fn(),
}))
vi.mock('@/purchase-transfer/transfer-lifecycle', () => ({
	isTransferablePurchase: vi.fn(),
}))
vi.mock('@casl/ability', () => ({ subject: vi.fn() }))
vi.mock(
	'@coursebuilder/commerce-next/post-purchase/subscription-welcome-page',
	() => ({
		SubscriptionWelcomePage: () => null,
	}),
)
vi.mock(
	'@coursebuilder/commerce-next/utils/serialize-for-next-response',
	() => ({
		convertToSerializeForNextResponse: (v: unknown) => v,
	}),
)
vi.mock('../_components/post-purchase-shell', () => ({
	PostPurchaseShell: ({
		step,
		children,
	}: {
		step: string
		children: ReactNode
	}) => <main data-step={step}>{children}</main>,
}))
vi.mock('../_components/claim-own-seat', () => ({
	ClaimOwnSeat: (props: object) => <p data-claim="">{JSON.stringify(props)}</p>,
}))
vi.mock('../_components/post-purchase-arrival', () => ({
	PostPurchaseArrival: () => null,
}))
vi.mock('../_components/post-purchase-icon', () => ({
	PostPurchaseIconBadge: () => null,
}))
vi.mock('../_components/post-purchase-parts', () => ({
	PURCHASE_PRIMARY_BUTTON: '',
	PurchaseCard: ({ children }: { children: ReactNode }) => children,
	PurchaseCardSection: ({ children }: { children: ReactNode }) => children,
	PurchaseHeading: ({ eyebrow }: { eyebrow: string }) => <h1>{eyebrow}</h1>,
	PurchaseRows: () => null,
}))
vi.mock('../_components/post-purchase-receipt', () => ({
	PurchaseInviteTeam: () => <p data-invite="" />,
	PurchaseInvoiceRow: () => null,
	PurchaseSeatTaken: () => <p data-taken="" />,
	PurchaseShareRow: () => null,
	PurchaseTransferRow: () => null,
}))
vi.mock('./welcome-discord-entry', () => ({
	PostPurchaseDiscordAccess: () => <p data-discord="" />,
}))
vi.mock('./welcome-start', () => ({
	productPagePath: vi.fn(),
	welcomeStart: vi.fn(),
}))
vi.mock('@/components/landing/type', () => ({ TYPE: {} }))
vi.mock('@/lib/purchase-artwork', () => ({ purchaseArtwork: vi.fn() }))

import Welcome from './page'

const render = async () =>
	renderToStaticMarkup(
		(await Welcome({
			searchParams: Promise.resolve({
				purchaseId: 'purchase-1',
				session_id: '',
				provider: 'x',
			}),
		})) as ReactElement,
	)

beforeEach(() => {
	vi.clearAllMocks()
})

describe('welcome page viewers', () => {
	it('a different account sees the message and getPurchaseDetails never runs', async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'other-1', email: 'stranger@example.test' } },
		})
		mocks.getPurchaseWithUser.mockResolvedValue({
			id: 'purchase-1',
			userId: 'owner-1',
			user: { email: 'owner@example.test' },
		})
		const html = await render()
		expect(html).toContain('This purchase belongs to a different account')
		expect(html).toContain('st***@example.test')
		expect(html).not.toContain('stranger@')
		expect(html).toContain('Sign out')
		expect(mocks.getPurchaseDetails).not.toHaveBeenCalled()
		expect(mocks.redirect).not.toHaveBeenCalled()
	})

	it('an unknown purchase still goes home, and details still load for the owner', async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'owner-1', email: 'o@example.test' } },
		})
		mocks.getPurchaseWithUser.mockResolvedValue(null)
		mocks.getPurchaseDetails.mockResolvedValue({ availableUpgrades: [] })
		await expect(render()).rejects.toThrow('NEXT_REDIRECT:/')
	})

	it('matches the owner by purchase email when the ids differ, as thanks does', async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'other-id', email: 'Owner@Example.test' } },
		})
		mocks.getPurchaseWithUser.mockResolvedValue({
			id: 'purchase-1',
			userId: 'owner-1',
			user: { email: 'owner@example.test' },
		})
		mocks.getPurchaseDetails.mockResolvedValue({
			purchase: { id: 'purchase-1', productId: 'p1', product: { name: 'x' } },
			availableUpgrades: [],
		})
		mocks.getProduct.mockResolvedValue({ id: 'p1', name: 'x', fields: {} })
		mocks.getProductResources.mockResolvedValue([])
		const html = await render().catch(() => '')
		expect(html).not.toContain('different account')
		expect(mocks.getPurchaseDetails).toHaveBeenCalledWith(
			'purchase-1',
			'owner-1',
		)
	})
})

describe('welcome page for a buyer of team seats', () => {
	async function renderTeam(
		bulkCoupon: { maxUses: number; usedCount: number },
		existingPurchase: object | null = null,
		status = 'Valid',
	) {
		const user = { id: 'owner-1', email: 'owner@example.test' }
		const purchase = {
			id: 'purchase-1',
			userId: user.id,
			user,
			status,
			productId: 'course',
			product: { name: 'Course' },
			bulkCoupon: { id: 'team', ...bulkCoupon },
		}
		mocks.getServerAuthSession.mockResolvedValue({ session: { user } })
		mocks.getPurchaseWithUser.mockResolvedValue(purchase)
		mocks.getPurchaseDetails.mockResolvedValue({
			purchase,
			existingPurchase,
			availableUpgrades: [],
		})
		mocks.getProduct.mockResolvedValue({ id: 'course', fields: {} })
		mocks.getProductResources.mockResolvedValue([])
		return render()
	}

	it('offers the one seat to the buyer first', async () => {
		const html = await renderTeam({ maxUses: 1, usedCount: 0 })
		expect(html).toContain('owner@example.test')
		expect(html).toContain('team')
		expect(html.indexOf('data-claim')).toBeGreaterThan(0)
		expect(html.indexOf('data-invite')).toBeGreaterThan(
			html.indexOf('data-claim'),
		)
		expect(html).toContain('Your team seat for')
		expect(html).toContain('data-step="claim"')
		expect(html).not.toContain('data-taken')
		// Discord is for people in the course.
		expect(html).not.toContain('data-discord')
	})

	it('says the seat is taken once somebody else has it', async () => {
		const html = await renderTeam({ maxUses: 1, usedCount: 1 })
		expect(html).toContain('data-step="taken"')
		expect(html).toContain('data-taken')
		expect(html).toContain('Your team seat for')
		expect(html).not.toMatch(/data-claim|data-invite|data-discord/)
	})

	it.each([
		['nobody has claimed yet', 0, true],
		['somebody else has claimed one', 2, true],
		['others have claimed them all', 5, false],
	])('says the seats are ready when %s', async (_, usedCount, invite) => {
		const html = await renderTeam({ maxUses: 5, usedCount })
		expect(html).toContain('data-step="seats"')
		expect(html).not.toMatch(/data-claim|data-taken/)
		expect(html.includes('data-invite')).toBe(invite)
	})

	it('says nothing new about refunded seats', async () => {
		const html = await renderTeam(
			{ maxUses: 5, usedCount: 0 },
			null,
			'Refunded',
		)
		expect(html).toContain('data-step="ready"')
	})

	it('says nothing about a claim on a refunded seat', async () => {
		const html = await renderTeam(
			{ maxUses: 1, usedCount: 1 },
			null,
			'Refunded',
		)
		expect(html).not.toContain('data-taken')
	})

	it.each([
		[
			'the seat is claimed',
			{ maxUses: 1, usedCount: 1 },
			{ id: 'mine' },
			false,
		],
		[
			'the buyer has a place',
			{ maxUses: 1, usedCount: 0 },
			{ id: 'mine' },
			true,
		],
		[
			'the buyer of a bigger team has a place',
			{ maxUses: 5, usedCount: 1 },
			{ id: 'mine' },
			true,
		],
	])('does not once %s', async (_, coupon, existing, invite) => {
		const html = await renderTeam(coupon, existing)
		expect(html).not.toMatch(/data-claim|data-taken/)
		expect(html).toContain('data-step="ready"')
		expect(html.includes('data-invite')).toBe(invite)
		expect(html).toContain('data-discord')
	})
})
