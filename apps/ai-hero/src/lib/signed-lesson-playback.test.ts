import { generateKeyPairSync } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getSignedLessonPlayback } from './signed-lesson-playback'

const mocks = vi.hoisted(() => ({
	gate: vi.fn(),
	tree: vi.fn(),
	session: vi.fn(),
	info: vi.fn(async (_event: string, _data: object) => {}),
}))
vi.mock('server-only', () => ({}))
// Signed playback asks the database nothing of its own.
vi.mock('@/db', () => {
	throw new Error('signed playback must not load the database')
})
vi.mock('@/server/logger', () => ({ log: { info: mocks.info } }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.session }))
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
const TESTER = '6b1f0c1e-0000-4000-8000-00000000abcd'
const signedInAs = (id: string | null) =>
	mocks.session.mockResolvedValue({
		session: id === null ? null : { user: { id } },
	})
const claimsOf = (token: string) =>
	JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString())

describe('server signed lesson playback boundary', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.unstubAllEnvs() // The test user is missing unless a test names one.
		vi.stubEnv('AIH_SIGNED_PLAYBACK_RESOURCES', 'cohort-xdy1m')
		signedInAs(TESTER)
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
		expect(mocks.session).not.toHaveBeenCalled()
	})

	describe('for the test account', () => {
		beforeEach(() => {
			vi.stubEnv('AIH_SIGNED_PLAYBACK_RESOURCES', '')
			vi.stubEnv('AIH_SIGNED_PLAYBACK_TEST_USER', TESTER)
		})

		it.each(['', 'cohort-xdy1m'])(
			'signs for two minutes, with the setting at "%s"',
			async (setting) => {
				vi.stubEnv('AIH_SIGNED_PLAYBACK_RESOURCES', setting)
				const playback = await getSignedLessonPlayback(input)
				expect(playback?.muxPlaybackId).toBe('signed-fixture')
				expect(playback?.signed?.ttlSeconds).toBe(120)
				for (const token of Object.values(playback!.tokens!)) {
					const { iat, exp } = claimsOf(token)
					expect(exp - iat).toBe(120)
					expect(exp).toBe(playback!.signed!.expiresAt)
				}
			},
		)

		it.each([
			['another user', 'another-user'],
			['a user whose id only starts the same', `${TESTER}0`],
			['a user whose id differs in case', TESTER.toUpperCase()],
			['a signed-out viewer', null],
			['a session without a user id', ''],
		])('changes nothing for %s', async (_, id) => {
			signedInAs(id)
			expect(await getSignedLessonPlayback(input)).toStrictEqual(PUBLIC)
			expect(mocks.gate).not.toHaveBeenCalled()
			expect(mocks.tree).not.toHaveBeenCalled()
			expect(mocks.info).not.toHaveBeenCalled()
		})

		it('keeps six hours for everybody else once the setting is on', async () => {
			vi.stubEnv('AIH_SIGNED_PLAYBACK_RESOURCES', 'cohort-xdy1m')
			signedInAs('another-user')
			const playback = await getSignedLessonPlayback(input)
			expect(playback?.signed?.ttlSeconds).toBe(21_600)
			for (const token of Object.values(playback!.tokens!)) {
				const { iat, exp } = claimsOf(token)
				expect(exp - iat).toBe(21_600)
			}
		})

		it.each([
			'',
			' ',
			'*',
			`${TESTER},another-user`,
			`${TESTER} another-user`,
			` ${TESTER}`,
			`${TESTER}\n`,
			`"${TESTER}"`,
			'tester@example.test',
		])('means nobody when the setting is %j', async (setting) => {
			vi.stubEnv('AIH_SIGNED_PLAYBACK_TEST_USER', setting)
			signedInAs(setting) // Not even somebody with that very id.
			expect(await getSignedLessonPlayback(input)).toStrictEqual(PUBLIC)
			signedInAs(TESTER)
			expect(await getSignedLessonPlayback(input)).toStrictEqual(PUBLIC)
			expect(mocks.session).not.toHaveBeenCalled()
			expect(mocks.gate).not.toHaveBeenCalled()
		})

		it('plays a lesson without a signed id as before', async () => {
			const video = { ...input.video, muxSignedPlaybackId: null }
			expect(await getSignedLessonPlayback({ ...input, video })).toStrictEqual(
				PUBLIC,
			)
			expect(mocks.session).not.toHaveBeenCalled()
		})

		it('plays the public id of a replaced video', async () => {
			const video = { ...input.video, muxAssetId: 'asset-replacement' }
			expect(await getSignedLessonPlayback({ ...input, video })).toStrictEqual(
				PUBLIC,
			)
			expect(mocks.info).toHaveBeenCalledWith(
				'video.signed_playback.fallback',
				{ resourceId: 'video-fixture', reason: 'asset_changed' },
			)
		})

		it('logs a pass and a fallback without saying who the viewer is', async () => {
			await getSignedLessonPlayback(input)
			vi.stubEnv('MUX_SIGNING_KEY_ID', '')
			await getSignedLessonPlayback(input)
			expect(mocks.info.mock.calls).toEqual([
				[
					'video.signed_playback.minted',
					{ resourceId: 'video-fixture', ms: expect.any(Number) },
				],
				[
					'video.signed_playback.fallback',
					{ resourceId: 'video-fixture', reason: 'missing_keys' },
				],
			])
		})

		it('keeps free lessons public and lessons without access closed', async () => {
			mocks.tree.mockResolvedValue(treeWith('free'))
			expect(await getSignedLessonPlayback(input)).toEqual(PUBLIC)
			mocks.gate.mockResolvedValue({ canViewLesson: false })
			expect(await getSignedLessonPlayback(input)).toBeNull()
		})

		it('plays the public id if the session cannot be read', async () => {
			mocks.session.mockRejectedValue(new Error('private database details'))
			expect(await getSignedLessonPlayback(input)).toStrictEqual(PUBLIC)
		})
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
