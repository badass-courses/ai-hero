import { generateKeyPairSync } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getSignedLessonPlayback } from './signed-lesson-playback'

const mocks = vi.hoisted(() => ({
	gate: vi.fn(),
	tree: vi.fn(),
	info: vi.fn(async (_event: string, _data: object) => {}),
}))
vi.mock('server-only', () => ({}))
// Signed playback asks the database nothing of its own.
vi.mock('@/db', () => {
	throw new Error('signed playback must not load the database')
})
vi.mock('@/server/logger', () => ({ log: { info: mocks.info } }))
vi.mock('@/utils/get-current-ability-rules', () => ({
	getAbilityForResource: mocks.gate,
	getRequestWorkshopAccessTree: mocks.tree,
}))

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const lesson = { fields: { visibility: 'unlisted' } }
const input = {
	moduleSlug: 'workshop-slug',
	lessonSlug: 'lesson-slug',
	lessons: [lesson, undefined],
	video: {
		id: 'video-fixture',
		muxPlaybackId: 'public-fixture',
		muxAssetId: 'asset-fixture',
		muxSignedPlaybackId: 'signed-fixture',
		muxSignedPlaybackAssetId: 'asset-fixture',
	},
}
/** The lesson in a section, as the access rules load it. */
const treeWith = (tier?: string) => ({
	id: 'workshop-fixture',
	type: 'workshop',
	resources: [
		{
			resourceId: 'section-fixture',
			metadata: tier ? { tier } : {},
			resource: {
				id: 'section-fixture',
				type: 'section',
				resources: [
					{
						resourceId: 'lesson-fixture',
						metadata: {},
						resource: {
							id: 'lesson-fixture',
							type: 'lesson',
							fields: {},
							resources: [],
						},
					},
				],
			},
		},
	],
})
const PUBLIC = { muxPlaybackId: 'public-fixture' }

describe('server signed lesson playback boundary', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.stubEnv('AIH_SIGNED_PLAYBACK_RESOURCES', 'cohort-xdy1m')
		vi.stubEnv('MUX_SIGNING_KEY_ID', 'key-fixture')
		vi.stubEnv(
			'MUX_SIGNING_KEY_PRIVATE',
			Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString(
				'base64',
			),
		)
		mocks.gate.mockResolvedValue({
			canViewLesson: true,
			lessonId: 'lesson-fixture',
		})
		mocks.tree.mockResolvedValue(treeWith())
	})

	it('signs for a viewer the page gate lets in', async () => {
		const playback = await getSignedLessonPlayback(input)
		expect(playback?.muxPlaybackId).toBe('signed-fixture')
		expect(playback?.signed?.publicPlaybackId).toBe('public-fixture')
		expect(mocks.gate).toHaveBeenCalledWith('lesson-slug', 'workshop-slug')
		// The tree the gate itself read, from the request's cache.
		expect(mocks.tree).toHaveBeenCalledWith('workshop-slug')
	})

	it.each([
		['the poster chosen for the lesson', 12.5, 12.5],
		['the first frame when none is chosen', null, 0],
	])('signs %s', async (_, thumbnailTime, time) => {
		const playback = await getSignedLessonPlayback({
			...input,
			lessons: [
				{ fields: { ...lesson.fields, thumbnailTime } },
				{ fields: { thumbnailTime: 99 } },
			],
		})
		const claims = playback!.tokens!.thumbnail.split('.')[1]!
		expect(JSON.parse(Buffer.from(claims, 'base64url').toString()).time).toBe(
			time,
		)
	})

	it('gives a viewer without access nothing', async () => {
		mocks.gate.mockResolvedValue({ canViewLesson: false })
		expect(await getSignedLessonPlayback(input)).toBeNull()
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('keeps a free section on the public id', async () => {
		mocks.tree.mockResolvedValue(treeWith('free'))
		expect(await getSignedLessonPlayback(input)).toEqual(PUBLIC)
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it.each([
		['lesson', [{ fields: { visibility: 'public' } }, undefined]],
		["solution's lesson", [lesson, { fields: { visibility: 'public' } }]],
	])('keeps a public %s on the public id', async (_, lessons) => {
		expect(await getSignedLessonPlayback({ ...input, lessons })).toEqual(PUBLIC)
	})

	it('ignores a signed id made for an asset the video no longer has', async () => {
		const video = { ...input.video, muxAssetId: 'asset-replacement' }
		expect(await getSignedLessonPlayback({ ...input, video })).toEqual(PUBLIC)
		expect(mocks.info).toHaveBeenCalledWith('video.signed_playback.fallback', {
			resourceId: 'video-fixture',
			reason: 'asset_changed',
		})
	})

	it.each([
		['missing', 'MUX_SIGNING_KEY_ID', '', 'missing_keys'],
		['unusable', 'MUX_SIGNING_KEY_PRIVATE', 'bm90IGEga2V5', 'mint_failed'],
	])('plays the public id with a %s key', async (_, name, value, reason) => {
		vi.stubEnv(name, value)
		expect(await getSignedLessonPlayback(input)).toEqual(PUBLIC)
		expect(mocks.info).toHaveBeenCalledWith('video.signed_playback.fallback', {
			resourceId: 'video-fixture',
			reason,
		})
	})

	it('changes nothing with the setting off', async () => {
		vi.stubEnv('AIH_SIGNED_PLAYBACK_RESOURCES', '')
		expect(await getSignedLessonPlayback(input)).toStrictEqual(PUBLIC)
		expect(mocks.gate).not.toHaveBeenCalled()
		expect(mocks.tree).not.toHaveBeenCalled()
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('plays the public id if the workshop cannot be read, without logging why', async () => {
		mocks.tree.mockRejectedValue(new Error('private database details'))
		expect(await getSignedLessonPlayback(input)).toEqual(PUBLIC)
		expect(mocks.info).toHaveBeenCalledWith('video.signed_playback.fallback', {
			resourceId: 'video-fixture',
			reason: 'scope_lookup_failed',
		})
	})
})
