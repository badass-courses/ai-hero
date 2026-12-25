import { beforeEach, describe, expect, it, vi } from 'vitest'

import { lessonPlaybackRouter } from './lesson-playback'

const mocks = vi.hoisted(() => ({ renew: vi.fn() }))
vi.mock('@/lib/lesson-playback-renewal', () => ({
	renewLessonPlayback: mocks.renew,
}))

const caller = lessonPlaybackRouter.createCaller({} as never)
const input = {
	moduleSlug: 'workshop-slug',
	lessonSlug: 'lesson-slug',
	isSolution: false,
	reason: 'after_sleep',
} as const

describe('lessonPlayback.renew', () => {
	beforeEach(() => {
		mocks.renew.mockReset().mockResolvedValue({ status: 'refused' })
	})

	it('asks about the lesson', async () => {
		expect(await caller.renew(input)).toEqual({ status: 'refused' })
		expect(mocks.renew).toHaveBeenCalledWith(input)
	})

	it('hands back everything the player needs to renew again', async () => {
		const answer = {
			status: 'ok',
			playback: {
				muxPlaybackId: 'signed-1',
				tokens: {
					playback: 'v',
					playbackAllowing480p: 'v-480p',
					thumbnail: 't',
					storyboard: 's',
				},
				signed: {
					assetId: 'asset-1',
					publicPlaybackId: 'public-1',
					expiresAt: 21_600,
					ttlSeconds: 21_600,
				},
			},
		}
		mocks.renew.mockResolvedValue(answer)
		// Through the output schema, which drops what it does not name.
		expect(await caller.renew(input)).toStrictEqual(answer)
	})

	it('will not take a playback id', async () => {
		await expect(
			caller.renew({ ...input, muxPlaybackId: 'any' } as never),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' })
		expect(mocks.renew).not.toHaveBeenCalled()
	})
})
