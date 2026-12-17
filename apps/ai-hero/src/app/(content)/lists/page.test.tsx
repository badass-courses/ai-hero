import { isValidElement, type ReactElement } from 'react'
import { expect, it, vi } from 'vitest'

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {},
	db: { query: { contentResource: { findMany } } },
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: vi.fn() }))
vi.mock('@/server/logger', () => ({ log: { error: vi.fn() } }))
vi.mock('@/lib/posts-query', () => ({ updatePost: vi.fn() }))
vi.mock('@/lib/typesense-query', () => ({
	deletePostInTypeSense: vi.fn(),
	upsertPostToTypeSense: vi.fn(),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }))
vi.mock('@/config', () => ({ default: { author: 'Test Author' } }))
vi.mock('@/components/layout-client', () => ({ default: () => null }))
vi.mock('./_components/personalized-lists', () => ({
	PersonalizedLists: () => null,
}))

import ListsPage from './page'

function row(id: string, state = 'published', visibility = 'public') {
	return {
		id,
		type: 'list',
		createdById: 'author',
		createdAt: null,
		updatedAt: null,
		deletedAt: null,
		organizationId: null,
		createdByOrganizationMembershipId: null,
		fields: {
			title: id,
			slug: id,
			state,
			visibility,
			description: 'A list',
			body: 'Not used by the table',
			github: 'https://example.test/internal',
			videoResourceId: 'unused-video',
		},
		resources: [],
	}
}

it('passes only public published lists and a public child count to the client', async () => {
	const publicList = {
		...row('public-list'),
		resources: [
			row('public-child'),
			row('draft-child', 'draft'),
			row('archived-child', 'archived'),
			row('unlisted-child', 'published', 'unlisted'),
		].map((resource) => ({ resource, deletedAt: null })),
	}
	findMany.mockResolvedValue([
		publicList,
		row('draft-list', 'draft'),
		row('archived-list', 'archived'),
		row('unlisted-list', 'published', 'unlisted'),
	])

	const page = await ListsPage()
	const table: ReactElement<{ lists: unknown }> =
		page.props.children.props.children[1]
	expect(isValidElement(table)).toBe(true)
	expect(table.props.lists).toEqual([
		{
			id: 'public-list',
			fields: {
				title: 'public-list',
				slug: 'public-list',
				description: 'A list',
				type: 'nextUp',
			},
			resourceCount: 1,
		},
	])
})
