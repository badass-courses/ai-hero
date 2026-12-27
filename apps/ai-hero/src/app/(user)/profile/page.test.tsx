import { beforeEach, expect, it, vi } from 'vitest'

const { getServerAuthSession } = vi.hoisted(() => ({
	getServerAuthSession: vi.fn(),
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession,
	getProviders: () => ({}),
}))
vi.mock('next/navigation', () => ({
	redirect: (path: string) => {
		throw new Error(`to ${path}`)
	},
	notFound: () => {
		throw new Error('not found')
	},
}))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/lib/library-query', () => ({ getLibraryEntries: vi.fn() }))
vi.mock('@/components/layout-client', () => ({ default: () => null }))
vi.mock('./_components/edit-profile-form', () => ({ default: () => null }))
vi.mock('./_components/library-section', () => ({ LibrarySection: () => null }))

import ProfilePage from './page'

beforeEach(() => {
	getServerAuthSession.mockResolvedValue({
		session: null,
		ability: { can: () => false },
	})
})

it.each([
	['denied', '/login?callbackUrl=/profile'],
	['something', '/'],
	[undefined, '/'],
])('sends a signed-out visitor with github=%s to %s', async (github, path) => {
	await expect(
		ProfilePage({ searchParams: Promise.resolve({ github }) }),
	).rejects.toThrow(new Error(`to ${path}`))
})
