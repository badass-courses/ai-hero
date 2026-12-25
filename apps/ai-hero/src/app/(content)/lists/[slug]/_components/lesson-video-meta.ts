/**
 * Thumbnail and duration for a lesson card, read off the lesson's own video
 * resource. Only present for top-level lessons: the deep list query stops one
 * level below a section, so lessons nested in one render without a poster
 * rather than costing another round trip per section.
 *
 * Only a post falls back to a still of its video, as on the landing cards.
 * Anything else shows an authored image or no poster.
 */
export function lessonVideoMeta(resource: any): {
	image?: string
	duration?: number
} {
	const video = resource?.resources?.find(
		(child: any) => child?.resource?.type === 'videoResource',
	)?.resource
	const playbackId =
		resource?.type === 'post' ? video?.fields?.muxPlaybackId : undefined
	const duration = video?.fields?.duration
	const authored =
		typeof resource?.fields?.image === 'string'
			? resource.fields.image
			: undefined
	const thumbnailTime =
		typeof resource?.fields?.thumbnailTime === 'number'
			? `&time=${resource.fields.thumbnailTime}`
			: ''

	return {
		image:
			authored ??
			(typeof playbackId === 'string' && playbackId
				? `https://image.mux.com/${playbackId}/thumbnail.jpg?width=264&height=156&fit_mode=smartcrop${thumbnailTime}`
				: undefined),
		duration: typeof duration === 'number' && duration > 0 ? duration : undefined,
	}
}
