import { ContentsTierSchema } from '@coursebuilder/ui/cms/manifest'
import { z } from 'zod'

// These actions own only the CMS tier. Omission leaves existing metadata alone.
export const ResourceEdgeMetadataSchema = z
	.strictObject({ tier: ContentsTierSchema.optional() })
	.optional()
