import z from 'zod'

import {
	ContentResourceSchema,
	productSchema,
} from '@coursebuilder/core/schemas'

import { PostTagsSchema } from './posts'
import { TagSchema } from './tags'

export const WorkshopFieldsSchema = z.object({
	title: z.string().min(1, { message: 'Title is required' }),
	subtitle: z.string().optional(),
	description: z.string().optional(),
	body: z.string().optional(),
	/**
	 * MDX for `/workshops/[slug]/for-teams`: the team story for this workshop,
	 * edited as a second body next to the sales copy (same pattern as a
	 * cohort's `postPurchaseBody`). Empty means the route is a 404.
	 */
	forTeamsBody: z.string().optional(),
	state: z.enum(['draft', 'published', 'archived', 'deleted']).default('draft'),
	startsAt: z.string().datetime().nullish(),
	endsAt: z.string().datetime().nullish(),
	timezone: z.string().default('America/Los_Angeles'),
	slug: z.string().min(1, { message: 'Slug is required' }),
	visibility: z.enum(['public', 'private', 'unlisted']).default('unlisted'),
	coverImage: z
		.object({
			url: z.string().optional(),
			alt: z.string().optional(),
		})
		.optional(),
	github: z.string().optional(),
	githubUrl: z.string().optional(),
	/**
	 * `false` for a workshop that is not an achievement of its own (a cohort's
	 * "Before We Start" setup): nowhere offers its certificate and the
	 * certificate API refuses it. Absent means it awards one.
	 */
	certificate: z.boolean().optional(),
})

/** Whether finishing this workshop earns a certificate of its own. */
export function workshopAwardsCertificate(
	fields?: { certificate?: unknown } | null,
) {
	return fields?.certificate !== false
}

/**
 * Define the workshop schema by extending ContentResourceSchema
 */
export const WorkshopSchema = ContentResourceSchema.merge(
	z.object({
		type: z.literal('workshop'),
		id: z.string(),
		fields: WorkshopFieldsSchema,
		tags: PostTagsSchema,
	}),
)

/**
 * Workshop resource type definition
 */
export type Workshop = z.infer<typeof WorkshopSchema>

export const MinimalWorkshopSchema = z.object({
	id: z.string(),
	type: z.literal('workshop'),
	fields: WorkshopFieldsSchema,
})

export type MinimalWorkshop = z.infer<typeof MinimalWorkshopSchema>

// Validate only what the index consumes. Optional fields in stored rows can
// be null, and unrelated workshop detail fields must not hide a valid card.
export const WorkshopIndexRowSchema = MinimalWorkshopSchema.extend({
	fields: WorkshopFieldsSchema.pick({
		title: true,
		slug: true,
		visibility: true,
		state: true,
	}).extend({ description: WorkshopFieldsSchema.shape.description.nullable() }),
})

/** Public card props, including the status shown while editor data loads. */
export function toWorkshopIndexItem({
	id,
	fields,
}: {
	id: string
	fields: Record<string, unknown> | null
}) {
	const text = (value: unknown) =>
		typeof value === 'string' ? value : undefined

	return {
		id,
		fields: {
			slug: text(fields?.slug),
			title: text(fields?.title),
			description: text(fields?.description),
			visibility: text(fields?.visibility),
			state: text(fields?.state),
		},
	}
}

export type WorkshopIndexItem = ReturnType<typeof toWorkshopIndexItem>

/**
 * Input type for workshop creation with lessons
 */
export type CreateWorkshopWithLessonsInput = {
	workshop: {
		title: string
		description?: string
		tagIds?: { id: string; fields: { label: string; name: string } }[] | null
	}
	createProduct?: boolean
	pricing: {
		price?: number | null
		quantity?: number | null
	}
	coupon?: {
		enabled: boolean
		percentageDiscount?: string
		expires?: Date
	}
	structure: Array<
		| {
				type: 'section'
				title: string
				lessons: { title: string; videoResourceId?: string }[]
		  }
		| { type: 'lesson'; title: string; videoResourceId?: string }
	>
}
