import { afterEach, describe, expect, it, vi } from 'vitest'

const update = vi.hoisted(() => vi.fn())

vi.mock('@/db', () => ({
	db: {},
	courseBuilderAdapter: { updateContentResourceFields: update },
}))
vi.mock('@/db/schema', () => ({ contentResource: {} }))
vi.mock('@/lib/typesense-query', () => ({ upsertPostToTypeSense: vi.fn() }))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }))

import {
	selectSyncTargets,
	syncPostFromGithubSource,
} from './github-source-sync'

const post = (githubSource: string) => ({ fields: { githubSource } })
const skillReadme = post(
	'https://github.com/mattpocock/skills/blob/main/README.md',
)
const skillFile = post(
	'https://github.com/mattpocock/skills/blob/main/skills/grill-me/SKILL.md',
)

describe('syncPostFromGithubSource', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
		vi.clearAllMocks()
	})

	it('refuses a foreign repo without fetching or writing', async () => {
		const fetchMock = vi.fn()
		vi.stubGlobal('fetch', fetchMock)
		const result = await syncPostFromGithubSource({
			id: 'post-1',
			fields: {
				githubSource: 'https://github.com/someone/private/blob/main/README.md',
			},
		})
		expect(result).toMatchObject({
			status: 'error',
			reason: expect.stringContaining('mattpocock/skills'),
		})
		expect(fetchMock).not.toHaveBeenCalled()
		expect(update).not.toHaveBeenCalled()
	})

	it('still syncs a post from the skills repo', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('# Grill me', { status: 200 })),
		)
		const result = await syncPostFromGithubSource({
			id: 'post-1',
			fields: { githubSource: 'mattpocock/skills/docs/productivity/grill-me.md' },
		})
		expect(result.status).toBe('updated')
		expect(update).toHaveBeenCalledWith({
			id: 'post-1',
			fields: expect.objectContaining({ body: '# Grill me' }),
		})
	})
})

describe('selectSyncTargets', () => {
	it('syncs nothing from another repo that shares the webhook', () => {
		// A Sandcastle README push: same path as the skills README, other repo.
		expect(
			selectSyncTargets([skillReadme, skillFile], {
				changedPaths: ['README.md'],
				repositoryFullName: 'mattpocock/sandcastle',
			}),
		).toEqual([])
	})

	it('syncs the changed file of the pushed repo', () => {
		expect(
			selectSyncTargets([skillReadme, skillFile], {
				changedPaths: ['README.md'],
				repositoryFullName: 'MattPocock/Skills',
			}),
		).toEqual([skillReadme])
	})

	it('syncs everything when the cron asks with no scope', () => {
		expect(selectSyncTargets([skillReadme, skillFile], {})).toEqual([
			skillReadme,
			skillFile,
		])
	})
})
