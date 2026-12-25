import { describe, expect, it } from 'vitest'

import { lessonVideoMeta } from './lesson-video-meta'

const resource = (type: string, fields: Record<string, unknown> = {}) => ({
	type,
	fields: { slug: 'one', ...fields },
	resources: [
		{
			resource: {
				type: 'videoResource',
				fields: { muxPlaybackId: 'video-1', duration: 432 },
			},
		},
	],
})

describe('lessonVideoMeta', () => {
	it('uses a still of the video for a post', () => {
		expect(lessonVideoMeta(resource('post', { thumbnailTime: 6 }))).toEqual({
			image:
				'https://image.mux.com/video-1/thumbnail.jpg?width=264&height=156&fit_mode=smartcrop&time=6',
			duration: 432,
		})
	})

	it.each(['lesson', 'exercise', 'solution', 'workshop'])(
		'shows no still for a %s, but keeps its duration',
		(type) => {
			const meta = lessonVideoMeta(resource(type))
			expect(meta).toEqual({ image: undefined, duration: 432 })
			expect(JSON.stringify(meta)).not.toContain('video-1')
		},
	)

	it.each(['post', 'lesson'])('prefers the authored image for a %s', (type) => {
		expect(
			lessonVideoMeta(resource(type, { image: 'https://img.test/a.png' })).image,
		).toBe('https://img.test/a.png')
	})
})
