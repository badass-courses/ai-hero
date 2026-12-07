import type { PropsWithChildren } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'

import ConfirmTeamInvoicePage from './page'

const state = vi.hoisted(() => ({
	pending: vi.fn(),
	recoverable: vi.fn(),
	result: vi.fn(),
}))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: PropsWithChildren) => children,
}))
vi.mock('@/db', () => ({ courseBuilderAdapter: { getProduct: vi.fn() } }))
vi.mock('@/lib/team-invoice/team-invoice-server', () => ({
	teamInvoiceServerDeps: () => ({
		pending: { get: state.pending },
		accepted: { findForRecovery: state.recoverable },
		idempotency: { get: state.result },
	}),
}))
vi.mock('@/components/team-invoice/team-invoice-actions', () => ({
	confirmTeamInvoiceAction: vi.fn(),
	recoverTeamInvoiceAction: vi.fn(),
}))

const render = async () =>
	renderToStaticMarkup(
		await ConfirmTeamInvoicePage({
			params: Promise.resolve({ token: 'x'.repeat(43) }),
		}),
	)

beforeEach(() => {
	state.pending.mockResolvedValue(null)
	state.recoverable.mockResolvedValue(null)
	state.result.mockResolvedValue(null)
})

it('does not promise a new link for a token without an accepted order', async () => {
	const html = await render()
	expect(html).toContain('This link has expired or was already used.')
	expect(html).not.toContain('Email me a new link')
})

it('shows recovery for a retained unconfirmed lock but not an already sent one', async () => {
	state.recoverable.mockResolvedValue({
		startedAt: '2026-12-22T07:55:00.000Z',
		request: {
			billingEmail: 'billing@example.test',
			productId: 'product-ma254',
			seats: 5,
			companyName: 'Example Co',
		},
	})
	const html = await render()
	expect(html).toContain('Email me a new link')
	expect(html).not.toContain('billing@example.test')
	state.result.mockResolvedValue({ kind: 'sent' })
	expect(await render()).not.toContain('Email me a new link')
})
