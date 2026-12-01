import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getPaginatedVideoResources } from '@/lib/video-resource-read'
import { createTRPCContext } from '@/trpc/api/trpc'

import { videoResourceRouter } from './videoResource'

vi.mock('@/db', () => ({ db: {}, courseBuilderAdapter: {} }))
vi.mock('@/lib/video-resource-query', () => ({
	attachVideoResourceToPost: vi.fn(),
	detachVideoResourceFromPost: vi.fn(),
}))
vi.mock('@/lib/video-resource-read', () => ({
	getAllVideoResources: vi.fn(),
	getPaginatedVideoResources: vi.fn(),
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: async () => ({
		session: { user: { id: 'video-editor' } },
		ability: { can: () => true },
	}),
}))

async function caller() {
	return videoResourceRouter.createCaller(
		await createTRPCContext({ headers: new Headers() }),
	)
}

describe('video resource pagination', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('starts at the first page with a limit of 20 when input is omitted', async () => {
		await (await caller()).getPaginated()

		expect(getPaginatedVideoResources).toHaveBeenCalledWith(20, undefined)
	})

	it('passes through the cursor and defaults the limit to 20', async () => {
		await (await caller()).getPaginated({ cursor: 'next-page' })

		expect(getPaginatedVideoResources).toHaveBeenCalledWith(20, 'next-page')
	})
})
