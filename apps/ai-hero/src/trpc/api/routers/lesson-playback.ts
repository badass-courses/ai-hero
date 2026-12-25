import { renewLessonPlayback } from '@/lib/lesson-playback-renewal'
import { RENEWAL_REASONS } from '@/lib/signed-playback-events'
import { createTRPCRouter, procedure } from '@/trpc/api/trpc'
import { z } from 'zod'

const playbackSchema = z.object({
	muxPlaybackId: z.string(),
	tokens: z
		.object({
			playback: z.string(),
			playbackAllowing480p: z.string(),
			thumbnail: z.string(),
			storyboard: z.string(),
		})
		.optional(),
	signed: z
		.object({
			assetId: z.string(),
			publicPlaybackId: z.string(),
			expiresAt: z.number(),
			ttlSeconds: z.number(),
		})
		.optional(),
})

export const lessonPlaybackRouter = createTRPCRouter({
	/** A mutation, so no cache or prefetch can ever hold a pass. */
	renew: procedure
		.public({
			reason:
				"Runs the lesson page's own access check; free lessons play signed out.",
		})
		.output(
			z.discriminatedUnion('status', [
				z.object({ status: z.literal('ok'), playback: playbackSchema }),
				z.object({ status: z.literal('refused') }),
			]),
		)
		.input(
			z
				.object({
					moduleSlug: z.string().min(1).max(255),
					lessonSlug: z.string().min(1).max(255),
					isSolution: z.boolean(),
					reason: z.enum(RENEWAL_REASONS),
				})
				// An unknown key, such as a playback id, is refused, not ignored.
				.strict(),
		)
		.mutation(({ input }) => renewLessonPlayback(input)),
})
