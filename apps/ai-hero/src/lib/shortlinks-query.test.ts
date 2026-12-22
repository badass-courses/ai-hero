import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
	createShortlink,
	createShortlinkAttribution,
	deleteShortlink,
	getShortlinkBySlug,
	recordClick,
	updateShortlink,
} from './shortlinks-query'
import { buildPersonalAccessTokenAbility } from '@/server/pat-scopes'

import { ShortlinkMetadataSchema } from './shortlinks-types'

const mocks = vi.hoisted(() => {
	const findFirst = vi.fn()
	const redisGet = vi.fn()
	const redisSet = vi.fn()
	const redisDel = vi.fn()
	const updateWhere = vi.fn()
	const updateSet = vi.fn(() => ({ where: updateWhere }))
	const update = vi.fn(() => ({ set: updateSet }))
	const insertValues = vi.fn()
	const insert = vi.fn(() => ({ values: insertValues }))
	const guid = vi.fn(() => 'abc123def456')

	return {
		findFirst,
		redisGet,
		redisSet,
		redisDel,
		update,
		updateSet,
		updateWhere,
		insert,
		insertValues,
		guid,
		log: {
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
		},
	}
})

vi.mock('@/db', () => ({
	db: {
		query: {
			shortlink: {
				findFirst: mocks.findFirst,
			},
		},
		update: mocks.update,
		insert: mocks.insert,
	},
}))

vi.mock('@/server/auth', () => ({
	getServerAuthSession: vi.fn(),
}))

vi.mock('@/server/logger', () => ({
	log: mocks.log,
}))

vi.mock('@/server/redis-client', () => ({
	redis: {
		get: mocks.redisGet,
		set: mocks.redisSet,
		del: mocks.redisDel,
	},
}))

vi.mock('next/cache', () => ({
	revalidateTag: vi.fn(),
}))

vi.mock('@coursebuilder/utils/guid', () => ({
	guid: mocks.guid,
}))

const allowedAuth = {
	ability: {
		can: () => true,
	} as any,
}
const scopedShortlinkAuth = {
	ability: buildPersonalAccessTokenAbility(['shortlinks:manage']),
	userId: 'user_1',
}
// Abilities that pass the mutation check but NOT canManageShortlinks — the
// post-write read-back must not re-run authorization against them.
const createContentOnlyAuth = {
	ability: {
		can: (action: string, subj: unknown) =>
			action === 'create' && subj === 'Content',
	} as any,
	userId: 'user_1',
}
const updateContentOnlyAuth = {
	ability: {
		can: (action: string, subj: unknown) =>
			action === 'update' && subj === 'Content',
	} as any,
	userId: 'user_1',
}

const metadataV1 = {
	schemaVersion: 1,
	campaign: 'cohort_004',
	campaignPhase: 'warmup',
	sourceSurface: 'broadcast',
	sourceId: 'cc004_warmup_01',
	contentSlug: 'agentic-workflows-real-code',
	contentTopic: 'ai_workflow',
	contentIntent: 'problem_aware',
	valuePath: 'ai_coding_workflow',
	createdFor: 'campaign',
} as const

beforeEach(() => {
	vi.clearAllMocks()
})

const valuePathMetadata = {
	...metadataV1,
	linkRole: 'share_value_path',
	signupSurface: 'skills_newsletter',
} as const

describe('shortlink metadata persistence', () => {
	it('accepts value path link role and signup surface metadata', () => {
		expect(ShortlinkMetadataSchema.parse(valuePathMetadata)).toEqual(
			valuePathMetadata,
		)
	})

	it('rejects invalid value path link metadata fields', () => {
		expect(() =>
			ShortlinkMetadataSchema.parse({
				...metadataV1,
				linkRole: 'team_share',
			}),
		).toThrow()
		expect(() =>
			ShortlinkMetadataSchema.parse({
				...metadataV1,
				signupSurface: 'footer_form',
			}),
		).toThrow()
	})

	it('preserves existing metadata when update input omits metadata', async () => {
		mocks.findFirst
			.mockResolvedValueOnce({
				id: 'shortlink_123',
				slug: 'cc004-warmup-01',
				url: 'https://www.aihero.dev/old',
				description: 'old',
				metadata: metadataV1,
			})
			.mockResolvedValueOnce({
				id: 'shortlink_123',
				slug: 'cc004-warmup-01',
				url: 'https://www.aihero.dev/new',
				description: 'old',
				metadata: metadataV1,
			})

		await updateShortlink(
			{ id: 'shortlink_123', url: 'https://www.aihero.dev/new' },
			allowedAuth,
		)

		expect(mocks.updateSet).toHaveBeenCalledWith(
			expect.objectContaining({ metadata: metadataV1 }),
		)
	})

	it('creates shortlinks with value path metadata', async () => {
		mocks.findFirst.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
			id: 'shortlink_123',
			slug: 'skills-share',
			url: 'https://www.aihero.dev/skills',
			description: 'Skills share',
			metadata: valuePathMetadata,
		})
		mocks.insertValues.mockReturnValueOnce({
			$returningId: vi.fn().mockResolvedValue([{ id: 'shortlink_123' }]),
		})

		await createShortlink(
			{
				slug: 'skills-share',
				url: 'https://www.aihero.dev/skills',
				description: 'Skills share',
				metadata: valuePathMetadata,
			},
			scopedShortlinkAuth,
		)

		expect(mocks.insertValues).toHaveBeenCalledWith(
			expect.objectContaining({ metadata: valuePathMetadata }),
		)
	})

	it('updates shortlinks with value path metadata', async () => {
		mocks.findFirst
			.mockResolvedValueOnce({
				id: 'shortlink_123',
				slug: 'cc004-warmup-01',
				url: 'https://www.aihero.dev/old',
				description: 'old',
				metadata: metadataV1,
			})
			.mockResolvedValueOnce({
				id: 'shortlink_123',
				slug: 'cc004-warmup-01',
				url: 'https://www.aihero.dev/old',
				description: 'old',
				metadata: valuePathMetadata,
			})

		await updateShortlink(
			{ id: 'shortlink_123', metadata: valuePathMetadata },
			scopedShortlinkAuth,
		)

		expect(mocks.updateSet).toHaveBeenCalledWith(
			expect.objectContaining({ metadata: valuePathMetadata }),
		)
	})

	it('returns the created shortlink to a create-Content-only ability', async () => {
		const created = {
			id: 'shortlink_123',
			slug: 'content-scoped',
			url: 'https://www.aihero.dev/content-scoped',
			description: null,
			metadata: null,
		}
		mocks.findFirst.mockResolvedValueOnce(undefined).mockResolvedValueOnce(created)
		mocks.insertValues.mockReturnValueOnce({
			$returningId: vi.fn().mockResolvedValue([{ id: 'shortlink_123' }]),
		})

		await expect(
			createShortlink(
				{
					slug: 'content-scoped',
					url: 'https://www.aihero.dev/content-scoped',
				},
				createContentOnlyAuth,
			),
		).resolves.toEqual(created)
	})

	it('refuses to repoint or delete a link for an update/delete-Content-only ability (sec-047)', async () => {
		await expect(
			updateShortlink(
				{ id: 'shortlink_123', url: 'https://www.aihero.dev/new' },
				updateContentOnlyAuth,
			),
		).rejects.toThrow('Unauthorized')
		await expect(
			deleteShortlink('shortlink_123', {
				ability: {
					can: (action: string, subj: unknown) =>
						action === 'delete' && subj === 'Content',
				} as any,
				userId: 'user_1',
			}),
		).rejects.toThrow('Unauthorized')
		expect(mocks.findFirst).not.toHaveBeenCalled()
	})

	it('lets a shortlinks:manage token repoint a link', async () => {
		const updated = {
			id: 'shortlink_123',
			slug: 'cc004-warmup-01',
			url: 'https://www.aihero.dev/new',
			description: 'old',
			metadata: metadataV1,
		}
		mocks.findFirst
			.mockResolvedValueOnce({
				id: 'shortlink_123',
				slug: 'cc004-warmup-01',
				url: 'https://www.aihero.dev/old',
				description: 'old',
				metadata: metadataV1,
			})
			.mockResolvedValueOnce(updated)

		await expect(
			updateShortlink(
				{ id: 'shortlink_123', url: 'https://www.aihero.dev/new' },
				scopedShortlinkAuth,
			),
		).resolves.toEqual(updated)
	})

	it('clears existing metadata when update input passes null metadata', async () => {
		mocks.findFirst
			.mockResolvedValueOnce({
				id: 'shortlink_123',
				slug: 'cc004-warmup-01',
				url: 'https://www.aihero.dev/old',
				description: 'old',
				metadata: metadataV1,
			})
			.mockResolvedValueOnce({
				id: 'shortlink_123',
				slug: 'cc004-warmup-01',
				url: 'https://www.aihero.dev/old',
				description: 'old',
				metadata: null,
			})

		await updateShortlink({ id: 'shortlink_123', metadata: null }, allowedAuth)

		expect(mocks.updateSet).toHaveBeenCalledWith(
			expect.objectContaining({ metadata: null }),
		)
	})
})

describe('getShortlinkBySlug', () => {
	it('redirects from the database when the cache is unavailable', async () => {
		const link = { id: 'test-link', slug: 'test-link', url: 'https://www.aihero.dev/cohorts/test', metadata: metadataV1 }
		mocks.redisGet.mockRejectedValueOnce(new Error('cache-unavailable'))
		mocks.redisSet.mockRejectedValueOnce(new Error('cache-unavailable'))
		mocks.findFirst.mockResolvedValueOnce(link)
		expect(await getShortlinkBySlug('test-link')).toEqual(link)
	})
	it('returns a valid cached shortlink without hitting the database', async () => {
		const cached = {
			id: 'shortlink_123',
			slug: 'valid-link',
			url: 'https://www.aihero.dev/valid',
			description: null,
			metadata: null,
			clicks: 0,
			createdById: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		}
		mocks.redisGet.mockResolvedValueOnce(cached)

		await expect(getShortlinkBySlug('valid-link')).resolves.toEqual(cached)

		expect(mocks.findFirst).not.toHaveBeenCalled()
		expect(mocks.redisDel).not.toHaveBeenCalled()
	})

	it('deletes malformed cached shortlinks and falls back to the database', async () => {
		const dbLink = {
			id: 'shortlink_456',
			slug: 'fixed-link',
			url: 'https://www.aihero.dev/fixed',
			description: null,
			metadata: null,
			clicks: 0,
			createdById: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		}
		mocks.redisGet.mockResolvedValueOnce({
			id: 'shortlink_bad',
			slug: 'fixed-link',
			url: undefined,
		})
		mocks.findFirst.mockResolvedValueOnce(dbLink)

		await expect(getShortlinkBySlug('fixed-link')).resolves.toEqual(dbLink)

		expect(mocks.redisDel).toHaveBeenCalledWith('shortlink:fixed-link')
		expect(mocks.redisSet).toHaveBeenCalledWith('shortlink:fixed-link', dbLink)
	})

	it('returns null for malformed database shortlinks instead of caching them', async () => {
		mocks.redisGet.mockResolvedValueOnce(null)
		mocks.findFirst.mockResolvedValueOnce({
			id: 'shortlink_bad',
			slug: 'bad-link',
			url: 'undefined',
		})

		await expect(getShortlinkBySlug('bad-link')).resolves.toBeNull()

		expect(mocks.redisSet).not.toHaveBeenCalled()
	})
})

describe('createShortlinkAttribution', () => {
	it('regenerates its internal ID after primary-key collisions', async () => {
		mocks.findFirst.mockResolvedValueOnce({
			id: 'shortlink_123',
			slug: 'campaign-link',
		})
		const primaryDuplicate = Object.assign(
			new Error("Duplicate entry 'abc12' for key 'PRIMARY'"),
			{ code: 'ER_DUP_ENTRY', errno: 1062 },
		)
		mocks.insertValues
			.mockRejectedValueOnce(primaryDuplicate)
			.mockRejectedValueOnce(primaryDuplicate)
			.mockResolvedValueOnce(undefined)

		await createShortlinkAttribution({
			shortlinkSlug: 'campaign-link',
			type: 'purchase',
			userId: 'user_1',
			email: 'reader@example.com',
		})

		expect(mocks.insertValues).toHaveBeenCalledTimes(3)
		expect(mocks.guid).toHaveBeenCalledTimes(3)
		expect(mocks.log.error).not.toHaveBeenCalled()
	})
})

describe('recordClick', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('uses the resolved link id and metadata without looking up the slug', async () => {
		await recordClick('cc004-warmup-01', {}, {
			id: 'shortlink_resolved',
			slug: 'cc004-warmup-01',
			metadata: valuePathMetadata,
		})

		expect(mocks.findFirst).not.toHaveBeenCalled()
		expect(mocks.updateWhere).toHaveBeenCalledOnce()
		expect(mocks.insertValues).toHaveBeenCalledWith(expect.objectContaining({
			shortlinkId: 'shortlink_resolved',
			metadata: valuePathMetadata,
		}))
	})

	it('preserves legacy metadata fallback for a resolved link', async () => {
		await recordClick('hUsWyq', {}, {
			id: 'shortlink_resolved',
			slug: 'hUsWyq',
			metadata: null,
		})

		expect(mocks.findFirst).not.toHaveBeenCalled()
		expect(mocks.insertValues).toHaveBeenCalledWith(expect.objectContaining({
			shortlinkId: 'shortlink_resolved',
			metadata: expect.objectContaining({ sourceId: 'x_launch_post' }),
		}))
	})

	it.each(['lookup', 'update', 'insert'] as const)('logs %s errors without throwing', async (operation) => {
		const error = new Error('synthetic database error')
		const link = { id: 'shortlink_resolved', slug: 'test-link', metadata: null }
		if (operation === 'lookup') mocks.findFirst.mockRejectedValueOnce(error)
		if (operation === 'update') mocks.updateWhere.mockRejectedValueOnce(error)
		if (operation === 'insert') mocks.insertValues.mockRejectedValueOnce(error)

		await expect(recordClick('test-link', {}, operation === 'lookup' ? undefined : link)).resolves.toBeUndefined()
		expect(mocks.log.error).toHaveBeenCalledWith('shortlink.click.error', {
			slug: 'test-link',
			error: String(error),
		})
	})

	it('cuts headers to the column length so the click row still saves', async () => {
		const link = { id: 'shortlink_resolved', slug: 'test-link', metadata: null }
		const referrer = `https://example.com/?q=${'r'.repeat(2000)}`
		await recordClick(
			'test-link',
			{ referrer, userAgent: 'u'.repeat(2000) },
			link,
		)
		expect(mocks.insertValues).toHaveBeenCalledWith(
			expect.objectContaining({
				referrer: referrer.slice(0, 500),
				userAgent: 'u'.repeat(500),
			}),
		)
	})

	it('warns without writing when the slug lookup finds no link', async () => {
		mocks.findFirst.mockResolvedValueOnce(undefined)
		await expect(recordClick('missing-link', {})).resolves.toBeUndefined()
		expect(mocks.log.warn).toHaveBeenCalledWith('shortlink.click.notfound', { slug: 'missing-link' })
		expect(mocks.update).not.toHaveBeenCalled()
		expect(mocks.insert).not.toHaveBeenCalled()
	})

	it('snapshots current shortlink metadata onto the click event', async () => {
		mocks.findFirst.mockResolvedValueOnce({
			id: 'shortlink_123',
			slug: 'cc004-warmup-01',
			metadata: valuePathMetadata,
		})

		await recordClick('cc004-warmup-01', {
			referrer: 'https://example.com/email',
			userAgent: 'Mozilla/5.0',
			country: 'US',
			device: 'desktop',
		})

		expect(mocks.findFirst).toHaveBeenCalledOnce()
		expect(mocks.findFirst).toHaveBeenCalledWith({ where: expect.anything() })
		expect(mocks.insertValues).toHaveBeenCalledWith(
			expect.objectContaining({
				shortlinkId: 'shortlink_123',
				referrer: 'https://example.com/email',
				userAgent: 'Mozilla/5.0',
				country: 'US',
				device: 'desktop',
				metadata: valuePathMetadata,
			}),
		)
	})

	it('stores mapped click metadata snapshots for known legacy shortlinks', async () => {
		mocks.findFirst.mockResolvedValueOnce({
			id: 'shortlink_legacy_known',
			slug: 'hUsWyq',
			metadata: null,
		})

		await recordClick('hUsWyq', {})

		expect(mocks.insertValues).toHaveBeenCalledWith(
			expect.objectContaining({
				shortlinkId: 'shortlink_legacy_known',
				metadata: expect.objectContaining({
					campaign: 'c004',
					sourceId: 'x_launch_post',
				}),
			}),
		)
	})

	it('stores a null click metadata snapshot for unmapped legacy shortlinks', async () => {
		mocks.findFirst.mockResolvedValueOnce({
			id: 'shortlink_legacy',
			slug: 'legacy-link',
			metadata: null,
		})

		await recordClick('legacy-link', {})

		expect(mocks.insertValues).toHaveBeenCalledWith(
			expect.objectContaining({
				shortlinkId: 'shortlink_legacy',
				metadata: null,
			}),
		)
	})
})
