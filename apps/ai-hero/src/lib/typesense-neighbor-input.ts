import { z } from 'zod'

export const typesenseNeighborId = z.string().regex(/^[A-Za-z0-9_~-]{1,64}$/)
export const typesenseNeighborSkipIds = z.array(typesenseNeighborId).max(50)

// Related cards request five candidates plus up to 50 exclusions.
export const typesenseNeighborInput = z.object({
	documentId: typesenseNeighborId,
	numberOfNearestNeighborsToReturn: z.number().int().min(1).max(55).default(5),
	distanceThreshold: z.number().finite().min(0).max(1).default(1),
	documentIdsToSkip: typesenseNeighborSkipIds.optional(),
})
