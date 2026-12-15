import {
	typesenseNeighborId,
	typesenseNeighborInput,
	typesenseNeighborSkipIds,
} from '@/lib/typesense-neighbor-input'
import { getNearestNeighbour } from '@/lib/typesense-query'
import {
	relatedItemMeta,
	resolveRelatedPostItems,
} from '@/app/(content)/[post]/_components/related-posts'
import { createTRPCRouter, publicProcedure } from '@/trpc/api/trpc'
import { z } from 'zod'

export const typesenseRouter = createTRPCRouter({
	getRelatedPostItems: publicProcedure
		.input(
			z.object({
				postId: typesenseNeighborId,
				variant: z.enum(['section', 'suggested']),
				sectionTitle: z.string().optional(),
				documentIdsToSkip: typesenseNeighborSkipIds.optional(),
			}),
		)
		.query(async ({ input }) => {
			const result = await resolveRelatedPostItems({
				...input,
				personalized: true,
			})

			return result.items.map((item) => ({
				id: item.id,
				title: item.title,
				slug: item.slug,
				meta: relatedItemMeta(item),
			}))
		}),
	getNearestNeighbor: publicProcedure
		.input(typesenseNeighborInput)
		.query(async ({ input }) => {
			return await getNearestNeighbour(
				input.documentId,
				input.numberOfNearestNeighborsToReturn,
				input.distanceThreshold,
				input.documentIdsToSkip,
			)
		}),
})
