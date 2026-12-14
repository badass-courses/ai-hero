import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { log } from '@/server/logger'

import { getCachedMinimalWorkshop } from './workshops-query'

// Use React's real server cache, with a fresh renderer cache for each test,
// so the dedupe is proven against React rather than a stub.
const serverReact = await vi.hoisted(async () => {
	const { createRequire } = await import('node:module')
	const { dirname, join } = await import('node:path')
	const require = createRequire(import.meta.url)
	return require(
		join(dirname(require.resolve('react/package.json')), 'react.react-server.js'),
	) as {
		cache: typeof import('react').cache
		__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: {
			A: { getCacheForType<T>(create: () => T): T } | null
		}
	}
})
vi.mock('react', async (original) => ({
	...(await original<typeof import('react')>()),
	cache: serverReact.cache,
}))

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(async (): Promise<unknown> => undefined),
}))

vi.mock('next/cache', () => ({
	unstable_cache: (fn: unknown) => fn,
	revalidatePath: vi.fn(),
	revalidateTag: vi.fn(),
}))
vi.mock('@/db', () => ({
	db: { query: { contentResource: { findFirst: mocks.findFirst } } },
	courseBuilderAdapter: {},
}))
vi.mock('@/server/perf', () => ({
	measureIfSlow: ({ operation }: { operation: () => Promise<unknown> }) =>
		operation(),
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: vi.fn() }))
vi.mock('@/server/logger', () => ({
	log: {
		info: vi.fn(async () => {}),
		warn: vi.fn(async () => {}),
		error: vi.fn(async () => {}),
	},
}))
vi.mock('@/lib/content-navigation-query', () => ({ getContentNavigation: vi.fn() }))
vi.mock('@/lib/content-edit-guard', () => ({ requireContentUpdate: vi.fn() }))
vi.mock('./typesense-query', () => ({ upsertPostToTypeSense: vi.fn() }))

const internals = serverReact.__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE

function newRequest() {
	const entries = new Map<unknown, unknown>()
	internals.A = {
		getCacheForType<T>(create: () => T) {
			if (!entries.has(create)) entries.set(create, create())
			return entries.get(create) as T
		},
	}
}

describe('getCachedMinimalWorkshop for an unknown slug', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		newRequest()
	})

	afterEach(() => {
		internals.A = null
	})

	it('returns null and logs not-found at warn, never error', async () => {
		await expect(getCachedMinimalWorkshop('no-such-workshop')).resolves.toBeNull()

		expect(log.warn).toHaveBeenCalledWith('workshop.query.not-found', {
			moduleSlugOrId: 'no-such-workshop',
		})
		expect(log.error).not.toHaveBeenCalled()
	})

	it('looks up and logs once when metadata and page both ask in one request', async () => {
		const [metadata, page] = await Promise.all([
			getCachedMinimalWorkshop('no-such-workshop'),
			getCachedMinimalWorkshop('no-such-workshop'),
		])

		expect(metadata).toBeNull()
		expect(page).toBeNull()
		expect(mocks.findFirst).toHaveBeenCalledOnce()
		expect(log.warn).toHaveBeenCalledOnce()
	})

	it('looks up again in a new request', async () => {
		await getCachedMinimalWorkshop('no-such-workshop')
		newRequest()
		await getCachedMinimalWorkshop('no-such-workshop')

		expect(mocks.findFirst).toHaveBeenCalledTimes(2)
	})

	it('still returns a found workshop', async () => {
		mocks.findFirst.mockResolvedValueOnce({
			id: 'workshop-1',
			type: 'workshop',
			fields: { title: 'Workshop', slug: 'workshop-1' },
		})

		await expect(getCachedMinimalWorkshop('workshop-1')).resolves.toMatchObject({
			id: 'workshop-1',
		})
		expect(log.warn).not.toHaveBeenCalled()
	})
})
